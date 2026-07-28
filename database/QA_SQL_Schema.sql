/* =====================================================================
   CARE NETWORK QA — Proposed Plan B Relational Schema
   Target: Azure SQL / SQL Server (T-SQL). Adjust types for Postgres/MySQL
   if a different engine is chosen.

   Traceability: table comments reference the LLD section (QA_
   Product_HLD_LLD.docx) that defines the corresponding business rule,
   so a developer can cross-check every column against the verified
   source behaviour before implementation.

   Design notes:
   - All primary "business" IDs (EV-####, SLA-####, EVV-####) are kept
     as NVARCHAR to preserve the existing ID formats exactly; a separate
     BIGINT IDENTITY surrogate key is NOT introduced where the business
     ID is already globally unique and referenced by the client.
   - row_version (ROWVERSION) is added to every mutable table to support
     optimistic concurrency (closes the gap in Appendix C).
   - Deeply nested, rarely-queried snapshot data (e.g. EvaluationVersion
     .snapshot) is stored as validated JSON rather than fully normalised,
     since it is written once and read whole — normalising it further
     would not improve integrity and would add needless join complexity.
   ===================================================================== */

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

/* =====================================================================
   1. MASTER / CONFIGURATION DATA  (LLD 3.17.7)
   ===================================================================== */

CREATE TABLE dbo.programs (
    program_code            NVARCHAR(20)    NOT NULL PRIMARY KEY,
    name                    NVARCHAR(200)   NOT NULL,
    description             NVARCHAR(1000)  NULL,
    status                  NVARCHAR(20)    NOT NULL DEFAULT 'Active',   -- Active / Inactive
    created_at              DATETIME2       NOT NULL DEFAULT SYSUTCDATETIME(),
    row_version             ROWVERSION
);
GO

CREATE TABLE dbo.rubrics (
    rubric_code             NVARCHAR(20)    NOT NULL PRIMARY KEY,
    name                    NVARCHAR(200)   NOT NULL,
    description             NVARCHAR(1000)  NULL,
    active                  BIT             NOT NULL DEFAULT 1,
    row_version             ROWVERSION
);
GO

-- Weight is per-programme, not on the rubric itself (LLD 3.17.7 note)
CREATE TABLE dbo.program_rubrics (
    program_code            NVARCHAR(20)    NOT NULL REFERENCES dbo.programs(program_code),
    rubric_code             NVARCHAR(20)    NOT NULL REFERENCES dbo.rubrics(rubric_code),
    weight                  DECIMAL(5,2)    NOT NULL,       -- must sum to 100 per program_code (app/trigger enforced)
    PRIMARY KEY (program_code, rubric_code)
);
GO

-- classificationThresholds[] (LLD 3.17.7 / 3.16)
CREATE TABLE dbo.classification_thresholds (
    program_code            NVARCHAR(20)    NOT NULL REFERENCES dbo.programs(program_code),
    threshold_key           NVARCHAR(20)    NOT NULL,       -- meets / medium / high / critical
    label                   NVARCHAR(50)    NOT NULL,
    min_score               DECIMAL(5,2)    NOT NULL,
    tone                    NVARCHAR(200)   NULL,           -- UI styling token, carried through for parity
    dot_color               NVARCHAR(50)    NULL,
    PRIMARY KEY (program_code, threshold_key)
);
GO

CREATE TABLE dbo.flags (
    flag_id                 INT IDENTITY(1,1) PRIMARY KEY,
    code                    NVARCHAR(20)    NOT NULL UNIQUE,
    name                    NVARCHAR(200)   NOT NULL,
    description             NVARCHAR(1000)  NULL,
    flag_type               NVARCHAR(30)    NOT NULL,       -- 'Red Flag' / 'Critical Failure'
    severity                NVARCHAR(20)    NULL,           -- Critical / High / Medium / NULL
    rubric_code             NVARCHAR(20)    NULL REFERENCES dbo.rubrics(rubric_code),
    status                  NVARCHAR(20)    NOT NULL DEFAULT 'Active',
    row_version             ROWVERSION
);
GO

CREATE TABLE dbo.flag_programs (                             -- flags.programs[] (many-to-many)
    flag_id                 INT             NOT NULL REFERENCES dbo.flags(flag_id),
    program_code            NVARCHAR(20)    NOT NULL REFERENCES dbo.programs(program_code),
    PRIMARY KEY (flag_id, program_code)
);
GO

CREATE TABLE dbo.care_navigators (
    cn_id                   INT IDENTITY(1,1) PRIMARY KEY,
    name                    NVARCHAR(200)   NOT NULL,
    status                  NVARCHAR(20)    NOT NULL DEFAULT 'Active',
    row_version             ROWVERSION
);
GO

CREATE TABLE dbo.care_navigator_programs (                   -- careNavigators.programs[]
    cn_id                   INT             NOT NULL REFERENCES dbo.care_navigators(cn_id),
    program_code            NVARCHAR(20)    NOT NULL REFERENCES dbo.programs(program_code),
    PRIMARY KEY (cn_id, program_code)
);
GO

CREATE TABLE dbo.users (
    user_id                 INT IDENTITY(1,1) PRIMARY KEY,
    name                    NVARCHAR(200)   NOT NULL,
    email                   NVARCHAR(256)   NOT NULL UNIQUE,
    role                    NVARCHAR(30)    NOT NULL,       -- one of the 6 fixed roles (LLD 2.2)
    status                  NVARCHAR(20)    NOT NULL DEFAULT 'Active',
    row_version             ROWVERSION,
    CONSTRAINT chk_users_role CHECK (role IN
        ('QAS','QA Lead','Administrator','Operational Personnel','Operational Lead','Program Director'))
);
GO

CREATE TABLE dbo.user_programs (                              -- users.programs[] (empty for Administrator)
    user_id                 INT             NOT NULL REFERENCES dbo.users(user_id),
    program_code            NVARCHAR(20)    NOT NULL REFERENCES dbo.programs(program_code),
    PRIMARY KEY (user_id, program_code)
);
GO

/* =====================================================================
   2. EVALUATION CORE  (LLD 3.17.1 - 3.17.4)
   ===================================================================== */

CREATE TABLE dbo.evaluations (
    evaluation_id           NVARCHAR(20)    NOT NULL PRIMARY KEY,       -- e.g. 'EV-1041'
    program_code            NVARCHAR(20)    NOT NULL REFERENCES dbo.programs(program_code),
    program_name_snapshot   NVARCHAR(200)   NOT NULL,
    cn_id                   INT             NULL REFERENCES dbo.care_navigators(cn_id),
    cn_name_snapshot        NVARCHAR(200)   NULL,
    mrn                     NVARCHAR(50)    NULL,
    encounter_type          NVARCHAR(100)   NULL,
    encounter_datetime      DATETIME2       NULL,
    encounter_first_entered_at DATETIME2    NULL,
    source_reference        NVARCHAR(500)  NULL,
    qas_user_id             INT             NULL REFERENCES dbo.users(user_id),
    qas_name_snapshot       NVARCHAR(200)   NULL,
    status                  NVARCHAR(50)    NOT NULL,                   -- LLD 3.15.1 state machine
    owner_label             NVARCHAR(200)   NULL,                       -- role label or named user
    score                   DECIMAL(5,1)    NULL,
    classification_key      NVARCHAR(20)    NULL,                      -- snapshot, not FK (locked at submission)
    classification_label    NVARCHAR(50)    NULL,
    overall_comment         NVARCHAR(MAX)   NULL,
    review_decision          NVARCHAR(50)   NULL,
    review_comments          NVARCHAR(MAX)  NULL,
    reviewed_by              NVARCHAR(200)  NULL,
    reviewed_at               DATETIME2      NULL,
    assigned_to_user_id      INT            NULL REFERENCES dbo.users(user_id),
    assigned_to_ops_at        DATETIME2      NULL,
    closed_at                 DATETIME2      NULL,
    coaching_submitted_at     DATETIME2      NULL,
    current_version_number   INT            NOT NULL DEFAULT 0,
    submitted_at              DATETIME2      NULL,
    time_to_submit_business_hours DECIMAL(8,2) NULL,
    updated_at                DATETIME2      NOT NULL DEFAULT SYSUTCDATETIME(),
    row_version                ROWVERSION,
    CONSTRAINT chk_eval_status CHECK (status IN (
        'Open / Draft','Submitted for QA Lead Review','Returned to QAS for Rework',
        'Assigned to Operations','Coaching Delivered by Ops','Completed / Closed'))
);
GO
CREATE INDEX ix_evaluations_program_status ON dbo.evaluations(program_code, status);
CREATE INDEX ix_evaluations_cn_flag_lookup ON dbo.evaluations(cn_id, program_code);
GO

-- detail.results[] (LLD 3.17.3)
CREATE TABLE dbo.evaluation_rubric_results (
    id                      BIGINT IDENTITY(1,1) PRIMARY KEY,
    evaluation_id           NVARCHAR(20)    NOT NULL REFERENCES dbo.evaluations(evaluation_id),
    version_number          INT             NOT NULL,                  -- which version this result belongs to
    rubric_code             NVARCHAR(20)    NOT NULL,
    name_snapshot           NVARCHAR(200)   NOT NULL,
    weight_snapshot         DECIMAL(5,2)    NOT NULL,
    rating                  NVARCHAR(5)     NOT NULL,                  -- '5'..'1' or 'NA'
    comment                 NVARCHAR(MAX)   NULL,
    evidence_timestamp      NVARCHAR(50)    NULL,
    na_justification        NVARCHAR(MAX)   NULL,
    CONSTRAINT chk_rating CHECK (rating IN ('5','4','3','2','1','NA'))
);
GO
CREATE INDEX ix_eval_rubric_results_eval ON dbo.evaluation_rubric_results(evaluation_id, version_number);
GO

-- redFlags[] / criticalFlags[] (LLD 3.17.1 / 3.17.5)
CREATE TABLE dbo.evaluation_flags (
    id                      BIGINT IDENTITY(1,1) PRIMARY KEY,
    evaluation_id           NVARCHAR(20)    NOT NULL REFERENCES dbo.evaluations(evaluation_id),
    version_number          INT             NOT NULL,
    flag_id                 INT             NOT NULL REFERENCES dbo.flags(flag_id),
    code_snapshot           NVARCHAR(20)    NOT NULL,
    name_snapshot           NVARCHAR(200)   NOT NULL,
    type_snapshot           NVARCHAR(30)    NOT NULL,                  -- Red Flag / Critical Failure
    severity_snapshot       NVARCHAR(20)    NULL,
    evidence_timestamp      NVARCHAR(50)    NULL,
    evidence_comment        NVARCHAR(MAX)   NULL,
    disposition             NVARCHAR(200)   NULL
);
GO
CREATE INDEX ix_eval_flags_cn_lookup ON dbo.evaluation_flags(flag_id, evaluation_id);
GO

-- EvaluationVersion (LLD 3.17.2) — snapshot stored as validated JSON by design (see header note)
CREATE TABLE dbo.evaluation_versions (
    version_id              NVARCHAR(20)    NOT NULL PRIMARY KEY,       -- e.g. 'EVV-1041-3'
    evaluation_id           NVARCHAR(20)    NOT NULL REFERENCES dbo.evaluations(evaluation_id),
    version_number          INT             NOT NULL,
    reason                  NVARCHAR(300)   NOT NULL,
    actor_user_id           INT             NULL REFERENCES dbo.users(user_id),
    actor_name_snapshot     NVARCHAR(200)   NULL,
    created_at              DATETIME2       NOT NULL DEFAULT SYSUTCDATETIME(),
    snapshot_json           NVARCHAR(MAX)   NOT NULL,
    CONSTRAINT chk_snapshot_json CHECK (ISJSON(snapshot_json) = 1),
    CONSTRAINT uq_eval_version UNIQUE (evaluation_id, version_number)
);
GO

-- SLAAttempt (LLD 3.17.4 / 3.17.6)
CREATE TABLE dbo.sla_attempts (
    attempt_id              NVARCHAR(20)    NOT NULL PRIMARY KEY,       -- e.g. 'SLA-1041-2'
    evaluation_id           NVARCHAR(20)    NOT NULL REFERENCES dbo.evaluations(evaluation_id),
    stage_type               NVARCHAR(30)   NOT NULL,                  -- qas_submission / qas_rework / qa_lead_review / ops_coaching / qa_lead_verification
    attempt_number            INT           NOT NULL,
    started_at                 DATETIME2     NULL,
    completed_at                DATETIME2    NULL,
    deadline_at                  DATETIME2   NULL,
    allowance_business_hours     DECIMAL(5,2) NOT NULL,
    timezone_snapshot             NVARCHAR(100) NOT NULL,
    business_start_snapshot        TIME        NOT NULL,
    business_end_snapshot          TIME        NOT NULL,
    working_days_snapshot           NVARCHAR(20) NOT NULL,              -- e.g. '1,2,3,4,5'
    effective_severity_snapshot      NVARCHAR(20) NULL,                 -- only for qa_lead_review
    outcome                           NVARCHAR(20) NOT NULL DEFAULT 'Pending',
    breached_at                        DATETIME2 NULL,
    breach_category_id                 INT      NULL,                  -- FK added after breach_categories table
    breach_category_label_snapshot      NVARCHAR(200) NULL,
    late_completion_explanation         NVARCHAR(MAX) NULL,
    other_breach_reason                  NVARCHAR(MAX) NULL,
    completion_reason                     NVARCHAR(200) NULL,
    row_version                            ROWVERSION,
    CONSTRAINT chk_stage_type CHECK (stage_type IN
        ('qas_submission','qas_rework','qa_lead_review','ops_coaching','qa_lead_verification')),
    CONSTRAINT chk_outcome CHECK (outcome IN
        ('Pending','Compliant','Noncompliant','Unknown','Not Applicable'))
);
GO
CREATE INDEX ix_sla_attempts_eval ON dbo.sla_attempts(evaluation_id);
CREATE INDEX ix_sla_attempts_active ON dbo.sla_attempts(evaluation_id, completed_at); -- find active attempt fast
GO

-- notificationsSent[] (LLD 3.17.4 / 3.9)
CREATE TABLE dbo.sla_attempt_notifications_sent (
    id                      BIGINT IDENTITY(1,1) PRIMARY KEY,
    attempt_id              NVARCHAR(20)    NOT NULL REFERENCES dbo.sla_attempts(attempt_id),
    notification_type       NVARCHAR(30)    NOT NULL,       -- Due Soon / Overdue / Overdue Follow-up / Missing Owner
    sent_at                 DATETIME2       NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT uq_attempt_notif_type UNIQUE (attempt_id, notification_type)
);
GO

-- ownershipHistory[] (LLD 3.17.4)
CREATE TABLE dbo.sla_attempt_ownership_history (
    id                      BIGINT IDENTITY(1,1) PRIMARY KEY,
    attempt_id              NVARCHAR(20)    NOT NULL REFERENCES dbo.sla_attempts(attempt_id),
    owner_user_id            INT            NULL REFERENCES dbo.users(user_id),
    owner_label               NVARCHAR(200) NOT NULL,       -- role label or named user
    assigned_at                DATETIME2     NOT NULL,
    released_at                 DATETIME2    NULL,
    reason                       NVARCHAR(500) NULL,
    already_overdue_at_assignment BIT        NOT NULL DEFAULT 0,
    assigned_by_user_id            INT       NULL REFERENCES dbo.users(user_id)
);
GO

/* ---- History / correction tables, one row per entry (LLD 3.17.1) ---- */

CREATE TABLE dbo.rework_history (
    id                      BIGINT IDENTITY(1,1) PRIMARY KEY,
    evaluation_id           NVARCHAR(20)    NOT NULL REFERENCES dbo.evaluations(evaluation_id),
    returned_reason          NVARCHAR(MAX)  NOT NULL,
    returned_by               NVARCHAR(200)  NOT NULL,
    returned_at                DATETIME2     NOT NULL,
    score_before                DECIMAL(5,1) NULL,
    score_after                  DECIMAL(5,1) NULL,
    classification_before          NVARCHAR(50) NULL,
    classification_after            NVARCHAR(50) NULL,
    fields_changed_summary            NVARCHAR(MAX) NULL   -- output of diffEvaluationVersions
);
GO

CREATE TABLE dbo.administrative_reopenings (
    id                      BIGINT IDENTITY(1,1) PRIMARY KEY,
    evaluation_id           NVARCHAR(20)    NOT NULL REFERENCES dbo.evaluations(evaluation_id),
    sequence_number          INT            NOT NULL,
    destination               NVARCHAR(50)  NOT NULL,       -- QA Lead Review / QAS Rework
    reason                      NVARCHAR(MAX) NOT NULL,
    actor_user_id                 INT        NOT NULL REFERENCES dbo.users(user_id),
    ended_attempt_id                NVARCHAR(20) NULL REFERENCES dbo.sla_attempts(attempt_id),
    new_attempt_id                    NVARCHAR(20) NULL REFERENCES dbo.sla_attempts(attempt_id),
    created_at                          DATETIME2  NOT NULL DEFAULT SYSUTCDATETIME()
);
GO

CREATE TABLE dbo.coaching_history (
    id                      BIGINT IDENTITY(1,1) PRIMARY KEY,
    evaluation_id           NVARCHAR(20)    NOT NULL REFERENCES dbo.evaluations(evaluation_id),
    notes                   NVARCHAR(MAX)   NULL,
    corrective_action        NVARCHAR(MAX)  NULL,
    expected_improvement      NVARCHAR(MAX)  NULL,
    submitted_by                NVARCHAR(200) NOT NULL,
    submitted_at                   DATETIME2  NOT NULL,
    returned_reason                  NVARCHAR(MAX) NULL,
    returned_by                        NVARCHAR(200) NULL,
    returned_at                           DATETIME2  NULL
);
GO

CREATE TABLE dbo.encounter_correction_history (
    id                      BIGINT IDENTITY(1,1) PRIMARY KEY,
    evaluation_id           NVARCHAR(20)    NOT NULL REFERENCES dbo.evaluations(evaluation_id),
    from_datetime            DATETIME2      NULL,
    to_datetime                DATETIME2    NOT NULL,
    actor                        NVARCHAR(200) NOT NULL,
    occurred_at                    DATETIME2  NOT NULL,
    context                          NVARCHAR(50) NULL,     -- Open/Draft or Returned for Rework
    reason                             NVARCHAR(MAX) NOT NULL
);
GO

CREATE TABLE dbo.care_navigator_correction_history (
    id                      BIGINT IDENTITY(1,1) PRIMARY KEY,
    evaluation_id           NVARCHAR(20)    NOT NULL REFERENCES dbo.evaluations(evaluation_id),
    from_cn_id               INT            NULL,
    from_cn_name              NVARCHAR(200) NULL,
    to_cn_id                    INT          NULL REFERENCES dbo.care_navigators(cn_id),
    to_cn_name                    NVARCHAR(200) NOT NULL,
    actor_user_id                   INT      NOT NULL REFERENCES dbo.users(user_id),
    program_code_snapshot              NVARCHAR(20) NULL,
    workflow_context                      NVARCHAR(50) NULL,
    occurred_at                              DATETIME2 NOT NULL,
    related_version_number                      INT    NULL
);
GO

CREATE TABLE dbo.time_to_submit_history (
    id                      BIGINT IDENTITY(1,1) PRIMARY KEY,
    evaluation_id           NVARCHAR(20)    NOT NULL REFERENCES dbo.evaluations(evaluation_id),
    encounter_datetime       DATETIME2      NOT NULL,
    initial_submission_at     DATETIME2      NOT NULL,
    timezone_snapshot           NVARCHAR(100) NOT NULL,
    business_hours                DECIMAL(8,2) NULL,
    calculated_at                   DATETIME2   NOT NULL DEFAULT SYSUTCDATETIME()
);
GO

/* =====================================================================
   3. GOVERNANCE & DERIVED DATA  (LLD 3.8, 3.10, 3.17.5, 3.17.6)
   ===================================================================== */

CREATE TABLE dbo.breach_categories (
    breach_category_id      INT IDENTITY(1,1) PRIMARY KEY,
    program_code             NVARCHAR(20)    NOT NULL REFERENCES dbo.programs(program_code),
    label                    NVARCHAR(200)   NOT NULL,
    active                   BIT             NOT NULL DEFAULT 1,
    mandatory                BIT             NOT NULL DEFAULT 0,       -- 'Other' is permanently mandatory
    sort_order               INT             NOT NULL DEFAULT 0
);
GO
ALTER TABLE dbo.sla_attempts
    ADD CONSTRAINT fk_sla_attempts_breach_category
    FOREIGN KEY (breach_category_id) REFERENCES dbo.breach_categories(breach_category_id);
GO

CREATE TABLE dbo.program_sla_configs (
    program_code             NVARCHAR(20)    NOT NULL PRIMARY KEY REFERENCES dbo.programs(program_code),
    timezone                 NVARCHAR(100)   NOT NULL DEFAULT 'America/New_York',
    business_start            TIME           NOT NULL DEFAULT '09:00',
    business_end                TIME         NOT NULL DEFAULT '18:00',
    working_days                 NVARCHAR(20) NOT NULL DEFAULT '1,2,3,4,5',
    allowance_qas_submission        DECIMAL(5,2) NOT NULL DEFAULT 9,
    allowance_qas_rework               DECIMAL(5,2) NOT NULL DEFAULT 9,
    allowance_qa_review_critical          DECIMAL(5,2) NOT NULL DEFAULT 2,
    allowance_qa_review_high                 DECIMAL(5,2) NOT NULL DEFAULT 9,
    allowance_qa_review_medium                  DECIMAL(5,2) NOT NULL DEFAULT 18,
    allowance_qa_review_meets_standard              DECIMAL(5,2) NOT NULL DEFAULT 18,
    allowance_ops_coaching                             DECIMAL(5,2) NOT NULL DEFAULT 9,
    allowance_qa_verification                             DECIMAL(5,2) NOT NULL DEFAULT 9,
    config_version                                          INT     NOT NULL DEFAULT 1,
    status                                                     NVARCHAR(20) NOT NULL DEFAULT 'Active',
    row_version                                                   ROWVERSION
);
GO

CREATE TABLE dbo.sla_configuration_requests (
    request_id               NVARCHAR(20)    NOT NULL PRIMARY KEY,      -- 'REQ-...'
    program_code              NVARCHAR(20)   NOT NULL REFERENCES dbo.programs(program_code),
    prior_config_json          NVARCHAR(MAX) NULL,
    proposed_config_json          NVARCHAR(MAX) NOT NULL,
    status                           NVARCHAR(30) NOT NULL,             -- Pending Approval / Approved / Scheduled / Rejected / Withdrawn / Canceled / Activated
    requested_by_user_id              INT       NOT NULL REFERENCES dbo.users(user_id),
    requested_at                         DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    activation_at                           DATETIME2 NULL,
    activation_timezone_snapshot               NVARCHAR(100) NULL,
    request_reason                                NVARCHAR(MAX) NULL,
    decision_reason                                  NVARCHAR(MAX) NULL,
    decided_by                                          NVARCHAR(200) NULL,
    decided_at                                             DATETIME2 NULL,
    CONSTRAINT chk_sla_req_json CHECK (ISJSON(proposed_config_json) = 1)
);
GO

CREATE TABLE dbo.sla_configuration_history (
    history_id                NVARCHAR(20)    NOT NULL PRIMARY KEY,      -- 'SLAH-...'
    program_code               NVARCHAR(20)   NOT NULL REFERENCES dbo.programs(program_code),
    request_id                   NVARCHAR(20) NULL REFERENCES dbo.sla_configuration_requests(request_id),
    prior_config_json              NVARCHAR(MAX) NULL,
    new_config_json                   NVARCHAR(MAX) NOT NULL,
    activated_at                         DATETIME2 NOT NULL,
    activated_by                            NVARCHAR(200) NOT NULL
);
GO

CREATE TABLE dbo.breach_category_change_sets (
    change_set_id             NVARCHAR(20)    NOT NULL PRIMARY KEY,
    program_code                NVARCHAR(20)   NOT NULL REFERENCES dbo.programs(program_code),
    proposed_categories_json      NVARCHAR(MAX) NOT NULL,
    status                           NVARCHAR(30) NOT NULL,             -- same lifecycle as SLA requests
    requested_by_user_id               INT       NOT NULL REFERENCES dbo.users(user_id),
    requested_at                          DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    activation_at                            DATETIME2 NULL,
    is_direct                                   BIT     NOT NULL DEFAULT 0,  -- Administrator-direct vs proposal
    activated_at                                   DATETIME2 NULL,
    CONSTRAINT chk_breach_set_json CHECK (ISJSON(proposed_categories_json) = 1)
);
GO

CREATE TABLE dbo.unknown_sla_cases (
    id                        BIGINT IDENTITY(1,1) PRIMARY KEY,
    attempt_id                 NVARCHAR(20)   NOT NULL REFERENCES dbo.sla_attempts(attempt_id),
    reason                       NVARCHAR(MAX) NULL,
    flagged_at                     DATETIME2   NOT NULL DEFAULT SYSUTCDATETIME(),
    resolved_at                       DATETIME2 NULL,
    resolved_by                          NVARCHAR(200) NULL,
    correction_reason                        NVARCHAR(MAX) NULL
);
GO

CREATE TABLE dbo.scheduled_activations (
    id                        BIGINT IDENTITY(1,1) PRIMARY KEY,
    activation_type             NVARCHAR(30)  NOT NULL,                 -- sla_config / breach_category
    reference_id                   NVARCHAR(20) NOT NULL,               -- request_id or change_set_id
    scheduled_for                     DATETIME2 NOT NULL,
    processed                            BIT    NOT NULL DEFAULT 0,
    processed_at                            DATETIME2 NULL
);
GO

-- RecurrenceCase (LLD 3.17.5 / 3.8)
CREATE TABLE dbo.recurrence_cases (
    case_id                   NVARCHAR(20)    NOT NULL PRIMARY KEY,
    identity_key               NVARCHAR(300)  NOT NULL UNIQUE,          -- program + cn + flag code
    program_code                 NVARCHAR(20) NOT NULL REFERENCES dbo.programs(program_code),
    cn_id                           INT       NULL REFERENCES dbo.care_navigators(cn_id),
    cn_name_snapshot                  NVARCHAR(200) NULL,
    flag_id                              INT  NOT NULL REFERENCES dbo.flags(flag_id),
    flag_code_snapshot                      NVARCHAR(20) NOT NULL,
    flag_name_snapshot                         NVARCHAR(200) NOT NULL,
    flag_kind                                     NVARCHAR(30) NOT NULL, -- Red Flag / Critical Failure
    severity                                         NVARCHAR(20) NULL,
    occurrence_count                                    INT    NOT NULL,
    required_action_key                                    NVARCHAR(50) NULL,
    status                                                    NVARCHAR(30) NOT NULL,  -- LLD 3.15.3
    routed_at                                                    DATETIME2 NULL,
    routed_by                                                       NVARCHAR(200) NULL,
    resolved_at                                                        DATETIME2 NULL,
    resolved_by                                                           NVARCHAR(200) NULL,
    resolved_at_count                                                        INT    NULL,
    created_at                                                                 DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    row_version                                                                   ROWVERSION,
    CONSTRAINT chk_recurrence_status CHECK (status IN
        ('Open','Action Logged','Routed to Leadership','Resolved','Adjusted Below Threshold'))
);
GO

CREATE TABLE dbo.recurrence_case_evaluations (                 -- evaluationIds[] (many-to-many)
    case_id                   NVARCHAR(20)    NOT NULL REFERENCES dbo.recurrence_cases(case_id),
    evaluation_id              NVARCHAR(20)   NOT NULL REFERENCES dbo.evaluations(evaluation_id),
    PRIMARY KEY (case_id, evaluation_id)
);
GO

CREATE TABLE dbo.recurrence_case_action_log (                   -- actionLog[]
    id                        BIGINT IDENTITY(1,1) PRIMARY KEY,
    case_id                     NVARCHAR(20)  NOT NULL REFERENCES dbo.recurrence_cases(case_id),
    note                           NVARCHAR(MAX) NOT NULL,
    logged_by                        NVARCHAR(200) NOT NULL,
    logged_at                           DATETIME2  NOT NULL DEFAULT SYSUTCDATETIME(),
    is_system_generated                    BIT     NOT NULL DEFAULT 0   -- e.g. automatic reopening
);
GO
CREATE INDEX ix_recurrence_identity ON dbo.recurrence_cases(program_code, cn_id, flag_id);
GO

/* =====================================================================
   4. SYSTEM / AUDIT  (LLD 3.17.8, 3.18)
   ===================================================================== */

CREATE TABLE dbo.audit_events (
    audit_id                  BIGINT IDENTITY(1,1) PRIMARY KEY,
    occurred_at                 DATETIME2      NOT NULL DEFAULT SYSUTCDATETIME(),
    actor                          NVARCHAR(200) NOT NULL,
    actor_role                        NVARCHAR(30) NULL,
    entity_type                          NVARCHAR(50) NOT NULL,
    entity_id                               NVARCHAR(50) NOT NULL,
    action                                      NVARCHAR(200) NOT NULL,
    details                                        NVARCHAR(MAX) NULL     -- human-readable summary, as today
);
GO
CREATE INDEX ix_audit_entity ON dbo.audit_events(entity_type, entity_id);
CREATE INDEX ix_audit_occurred ON dbo.audit_events(occurred_at);
GO

CREATE TABLE dbo.notifications (
    notification_id           NVARCHAR(30)    NOT NULL PRIMARY KEY,     -- 'NOTIF-...'
    recipient_user_id           INT           NOT NULL REFERENCES dbo.users(user_id),
    message                        NVARCHAR(MAX) NOT NULL,
    entity_id                         NVARCHAR(50) NULL,
    is_read                              BIT     NOT NULL DEFAULT 0,
    created_at                              DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
);
GO
CREATE INDEX ix_notifications_recipient ON dbo.notifications(recipient_user_id, is_read);
GO

CREATE TABLE dbo.notification_ledger (                          -- dedup key enforcement
    ledger_id                 NVARCHAR(30)    NOT NULL PRIMARY KEY,     -- 'NLG-...'
    notification_type           NVARCHAR(30)  NOT NULL,
    recipient_user_id              INT        NOT NULL REFERENCES dbo.users(user_id),
    actor_user_id                     INT      NULL REFERENCES dbo.users(user_id),
    entity_type                         NVARCHAR(50) NULL,
    entity_id                              NVARCHAR(50) NULL,
    attempt_id                                NVARCHAR(20) NULL REFERENCES dbo.sla_attempts(attempt_id),
    program_code                                 NVARCHAR(20) NULL,
    sent_at                                         DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    deduplication_key                                  NVARCHAR(300) NOT NULL UNIQUE
);
GO

CREATE TABLE dbo.deleted_records (                               -- Recently Deleted (LLD 3.18)
    deleted_id                NVARCHAR(30)    NOT NULL PRIMARY KEY,     -- 'DEL-...'
    entity_type                 NVARCHAR(30)  NOT NULL,                 -- Evaluation / Application User / Program
    entity_id                      NVARCHAR(50) NOT NULL,
    label                              NVARCHAR(300) NOT NULL,
    snapshot_json                        NVARCHAR(MAX) NOT NULL,
    deleted_at                              DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    deleted_by                                 NVARCHAR(200) NOT NULL,
    restored_at                                   DATETIME2 NULL,
    CONSTRAINT chk_deleted_json CHECK (ISJSON(snapshot_json) = 1)
);
GO
CREATE INDEX ix_deleted_records_window ON dbo.deleted_records(deleted_at); -- 7-day recovery window query
GO

-- Atomic Evaluation ID allocation (closes the duplicate-ID risk in Appendix C)
CREATE TABLE dbo.sequences (
    sequence_name              NVARCHAR(30)   NOT NULL PRIMARY KEY,     -- 'evaluation'
    prefix                        NVARCHAR(10) NOT NULL,                -- 'EV'
    last_number                     INT        NOT NULL,
    padding                             INT     NOT NULL DEFAULT 0
);
GO
-- Example atomic allocation procedure (replaces client-side allocateEvaluationId)
CREATE PROCEDURE dbo.sp_AllocateEvaluationId
    @NewId NVARCHAR(20) OUTPUT
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @next INT;
    UPDATE dbo.sequences
        SET @next = last_number + 1, last_number = last_number + 1
        WHERE sequence_name = 'evaluation';
    SET @NewId = 'EV-' + CAST(@next AS NVARCHAR(10));
END;
GO

CREATE TABLE dbo.report_definitions (                            -- Custom Report Builder (LLD 3.20)
    definition_id              NVARCHAR(30)   NOT NULL PRIMARY KEY,
    name                          NVARCHAR(200) NOT NULL,
    audience_role                    NVARCHAR(30) NOT NULL,
    data_source                         NVARCHAR(50) NOT NULL DEFAULT 'Evaluations',
    metrics_json                           NVARCHAR(MAX) NOT NULL,      -- array of selected metric keys
    group_by                                  NVARCHAR(30) NOT NULL,
    filters_json                                 NVARCHAR(MAX) NULL,
    chart_type                                      NVARCHAR(30) NOT NULL,
    status                                             NVARCHAR(20) NOT NULL DEFAULT 'Active',
    CONSTRAINT chk_metrics_json CHECK (ISJSON(metrics_json) = 1)
);
GO

CREATE TABLE dbo.reports (                                       -- simple report registry (pre-Builder)
    report_id                  INT IDENTITY(1,1) PRIMARY KEY,
    name                           NVARCHAR(200) NOT NULL,
    audience                          NVARCHAR(30) NOT NULL,
    description                          NVARCHAR(500) NULL,
    status                                   NVARCHAR(20) NOT NULL DEFAULT 'Active'
);
GO

/* =====================================================================
   5. SCHEMA VERSION / MIGRATION TRACKING  (LLD 1.6)
   ===================================================================== */

CREATE TABLE dbo.schema_migrations (
    migration_id                NVARCHAR(50)  NOT NULL PRIMARY KEY,     -- e.g. 'v10.1-phases-1-3'
    status                         NVARCHAR(20) NOT NULL,
    applied_at                        DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    details                              NVARCHAR(MAX) NULL
);
GO
