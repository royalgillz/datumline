// NOTIF's notification text renderer in the shared domain module
// (src/domain/notificationText.js, sub-slice 3b, area B6): the module
// contract, time rendering, name truncation, the unknown-type fallback, the
// label-map rule and the wording rules. The per-type titles and the catalog
// walk live in notification-text-templates.test.js.
//
// Expected behavior comes from:
//   - docs/intent/notifications/notifications-design.md, Rendering (pure
//     module shared by browser and server, label maps and time formatter
//     passed in, times in `params.timezone` with a zone abbreviation, titles
//     at most 120 characters, name snapshots truncated to 40, the fallback
//     "Notification on {entityId}") and Data Model (the closed params keys);
//   - docs/intent/recurrence/recurrence-specs.md RECUR-NOTIF-019;
//   - docs/research/slice3/decisions-3.md G34 (`{ title }` only, no body),
//     G31 (entity type and pool labels), G32 (tier text verbatim from
//     REQUIRED_ACTION_LABELS);
//   - docs/research/slice3/slice3-plan.json, 3b area B6: the signature
//     `renderNotification(notification, { labels, formatDateTime })`, where
//     `labels` is the UI-DS label module's maps (src/ui/labels.js, passed in,
//     never imported by the domain module) and `formatDateTime` is
//     src/ui/format.js's formatter.
//
// Contract choices where no design fixes the detail:
//   - `notification` is the record as the read endpoints return it: `type`,
//     `priority`, `params`, `link: { entityType, entityId, focus }` and
//     `programCode`; the fallback names `link.entityId`.
//   - The severity key is labelled through CLASSIFICATION_LABELS (the
//     severity and classification keys are the same four keys and UI-DS has
//     no other map for them).
//   - Which `formatDateTime` variant renders the due time is not fixed; the
//     tests require the formatter's output verbatim and, with the real
//     formatter, the local time of day and zone abbreviation.
//
// Test data only: every ID and name below is synthetic.
//
// Vitest project 'server' (node environment).
// @spec NOTIF-TEXT-001
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import { renderNotification } from '../../src/domain/notificationText.js';
import { NOTIFICATION_TYPES, categoryOf, linkFor } from '../../src/domain/notificationRules.js';
import * as uiLabels from '../../src/ui/labels.js';
import { formatDateTime } from '../../src/ui/format.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const ULID_A = '01JB0000000000000000000000';
const CN_ID = `CN-${ULID_A}`;
const RC_ID = `RC-${ULID_A}`;
const OWNER_ID = `USR-${ULID_A}`;

const ELLIPSIS = '…';

/** The browser's options: the UI-DS label maps and time formatter. */
const OPTIONS = Object.freeze({ labels: uiLabels, formatDateTime });

function entityFor(type, params) {
  const category = categoryOf(type);
  if (category === 'recurrence') return { entityType: 'recurrence_case', entityId: RC_ID };
  if (category === 'system') return { entityType: 'system', entityId: params.jobName ?? 'outbox' };
  if (category === 'governance') {
    const entityType = type.startsWith('breach_category_change_set_') ? 'breach_category_change_set' : 'sla_configuration_request';
    return { entityType, entityId: `${entityType === 'breach_category_change_set' ? 'BCS' : 'SCR'}-${ULID_A}` };
  }
  return { entityType: 'evaluation', entityId: params.evaluationId ?? 'EV-1040' };
}

/** A notification record as the read endpoints return it. */
function note(type, priority, params, extra = {}) {
  const entity = entityFor(type, params);
  return {
    id: `NOTIF-${ULID_A}`,
    type,
    category: categoryOf(type),
    priority,
    params,
    link: linkFor(type, entity),
    programCode: 'PRG1',
    readAtIso: null,
    workClosedAtIso: null,
    workClosedReason: null,
    ...extra,
  };
}

const render = (notification, options = OPTIONS) => renderNotification(notification, options);
const titleOf = (notification, options) => render(notification, options).title;

const name = (length) => 'Test CN '.concat('Q'.repeat(Math.max(0, length - 8))).slice(0, length);

describe('renderNotification module contract', () => {
  // @spec NOTIF-TEXT-001
  it('is exported by src/domain/notificationText.js and returns { title } only (decision G34)', () => {
    expect(typeof renderNotification).toBe('function');
    const result = render(note('evaluation_closed_not_escalated', 'info', { evaluationId: 'EV-1040' }));
    expect(result).toEqual({ title: 'EV-1040 closed, not escalated' });
  });

  // @spec NOTIF-TEXT-001
  it('is pure: it imports no UI, React, server or browser module, so browser and server share it', () => {
    const source = readFileSync(path.join(repoRoot, 'src/domain/notificationText.js'), 'utf8');
    const specifiers = [...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1] ?? m[2]);
    for (const specifier of specifiers) {
      expect(specifier, `import ${specifier}`).not.toMatch(/(^|\/)ui\/|^react|(^|\/)server\/|(^|\/)shell\/|(^|\/)data\/|^node:/);
    }
    expect(source).not.toMatch(/\b(window|document|localStorage|Intl\.DateTimeFormat)\b/);
  });

  // @spec NOTIF-TEXT-001
  it('does not mutate the notification it renders', () => {
    const notification = note('sla_due_soon', 'action', {
      evaluationId: 'EV-1040',
      stageType: 'qa_lead_review',
      dueAtIso: '2026-10-06T19:00:00.000Z',
      timezone: 'America/New_York',
    });
    const before = structuredClone(notification);
    render(notification);
    expect(notification).toEqual(before);
  });

  // @spec NOTIF-TEXT-002
  it('every browser module that renders a notification passes the UI-DS label maps and time formatter', () => {
    // The browser call sites (the bell, the center, or a shared helper they
    // use) import renderNotification and must hand it src/ui/labels.js and
    // src/ui/format.js's formatDateTime. The V1.103 files are not scanned.
    const excluded = new Set(['src/components', 'src/lib', 'src/domain', 'src/App.jsx', 'src/main.jsx']);
    const callers = [];
    const walk = (dir) => {
      for (const entry of readdirSync(path.join(repoRoot, dir))) {
        const rel = `${dir}/${entry}`;
        if (excluded.has(rel)) continue;
        if (statSync(path.join(repoRoot, rel)).isDirectory()) walk(rel);
        else if (/\.(js|jsx)$/.test(entry)) {
          const text = readFileSync(path.join(repoRoot, rel), 'utf8');
          if (/\brenderNotification\s*\(/.test(text)) callers.push({ rel, text });
        }
      }
    };
    walk('src');
    expect(callers.map((c) => c.rel).length, 'a browser module renders notifications').toBeGreaterThan(0);
    for (const { rel, text } of callers) {
      expect(text, `${rel} imports renderNotification from the domain module`).toMatch(/from\s+['"][^'"]*domain\/notificationText(\.js)?['"]/);
      expect(text, `${rel} imports the UI-DS label maps`).toMatch(/from\s+['"][^'"]*ui\/labels(\.js)?['"]/);
      expect(text, `${rel} imports the UI-DS time formatter`).toMatch(/\bformatDateTime\b[^;]*from\s+['"][^'"]*ui\/format(\.js)?['"]/);
    }
  });

  // @spec NOTIF-TEXT-002
  it('uses the label maps and the formatter it is given, not built-in copies', () => {
    const spy = vi.fn((iso, { timeZone }) => `<${iso}|${timeZone}>`);
    const labels = {
      ...uiLabels,
      STAGE_LABELS: { ...uiLabels.STAGE_LABELS, qa_lead_review: 'Stage Sentinel' },
    };
    const title = titleOf(
      note('sla_due_soon', 'action', {
        evaluationId: 'EV-1040',
        stageType: 'qa_lead_review',
        dueAtIso: '2026-10-06T19:00:00.000Z',
        timezone: 'America/Chicago',
      }),
      { labels, formatDateTime: spy },
    );
    expect(title).toBe('Due soon: EV-1040 Stage Sentinel, due <2026-10-06T19:00:00.000Z|America/Chicago>');
    expect(spy).toHaveBeenCalled();
  });
});

describe('times', () => {
  const dueSoon = (timezone) =>
    note('sla_due_soon', 'action', {
      evaluationId: 'EV-1040',
      stageType: 'qa_lead_review',
      dueAtIso: '2026-10-06T19:00:00.000Z',
      timezone,
    });

  // @spec NOTIF-TEXT-003
  it('formats the due time in params.timezone, passing that zone to the formatter', () => {
    const spy = vi.fn(() => 'DUE');
    render(dueSoon('America/Los_Angeles'), { labels: uiLabels, formatDateTime: spy });
    expect(spy).toHaveBeenCalledTimes(1);
    const [iso, opts] = spy.mock.calls[0];
    expect(iso).toBe('2026-10-06T19:00:00.000Z');
    expect(opts.timeZone).toBe('America/Los_Angeles');
    expect(opts.variant).not.toBe('relative');
  });

  // @spec NOTIF-TEXT-003
  it('renders the local time of day with an explicit zone abbreviation, whatever the host zone', () => {
    // 19:00Z on 6 Oct 2026 is 3:00 PM EDT in New York and 2:00 PM CDT in Chicago.
    expect(titleOf(dueSoon('America/New_York'))).toMatch(/^Due soon: EV-1040 QA Lead Review, due .*\b3:00\sPM\sEDT$/);
    expect(titleOf(dueSoon('America/Chicago'))).toMatch(/^Due soon: EV-1040 QA Lead Review, due .*\b2:00\sPM\sCDT$/);
  });
});

describe('name snapshots and length', () => {
  const opened = (snapshot) =>
    note('recurrence_case_opened', 'action', {
      careNavigatorId: CN_ID,
      careNavigatorNameSnapshot: snapshot,
      flagCode: 'RF-04',
      requiredActionKey: 'targeted_coaching',
    });
  const escalation = (snapshot) =>
    note('sla_overdue', 'escalation', {
      evaluationId: 'EV-1040',
      stageType: 'ops_coaching',
      dueAtIso: '2026-10-06T19:00:00.000Z',
      timezone: 'America/New_York',
      ownerUserId: OWNER_ID,
      ownerRole: 'ops_personnel',
      ownerNameSnapshot: snapshot,
    });

  // @spec NOTIF-TEXT-005
  it('truncates a careNavigatorNameSnapshot over 40 characters to its first 39 plus one ellipsis', () => {
    const tier = uiLabels.label(uiLabels.REQUIRED_ACTION_LABELS, 'targeted_coaching');
    for (const length of [41, 120, 200]) {
      const snapshot = name(length);
      const shown = `${snapshot.slice(0, 39)}${ELLIPSIS}`;
      expect(shown).toHaveLength(40);
      expect(titleOf(opened(snapshot))).toBe(`Recurrence case opened: ${shown} · RF-04, ${tier}`);
    }
  });

  // @spec NOTIF-TEXT-005
  it('keeps a careNavigatorNameSnapshot of 40 characters or fewer whole', () => {
    const tier = uiLabels.label(uiLabels.REQUIRED_ACTION_LABELS, 'targeted_coaching');
    for (const length of [1, 39, 40]) {
      const snapshot = length === 1 ? 'T' : name(length);
      expect(titleOf(opened(snapshot))).toBe(`Recurrence case opened: ${snapshot} · RF-04, ${tier}`);
    }
  });

  // @spec NOTIF-TEXT-005
  it('truncates an ownerNameSnapshot over 40 characters the same way and keeps 40 whole', () => {
    const long = name(41);
    expect(titleOf(escalation(long))).toBe(`Overdue: EV-1040 Ops Coaching, assigned to ${long.slice(0, 39)}${ELLIPSIS}`);
    const exact = name(40);
    expect(titleOf(escalation(exact))).toBe(`Overdue: EV-1040 Ops Coaching, assigned to ${exact}`);
  });

  // @spec NOTIF-TEXT-004
  it('keeps a title at 120 characters or fewer even with schema-maximum names and the longest labels', () => {
    const longestTier = Object.keys(uiLabels.REQUIRED_ACTION_LABELS).sort(
      (a, b) => uiLabels.label(uiLabels.REQUIRED_ACTION_LABELS, b).length - uiLabels.label(uiLabels.REQUIRED_ACTION_LABELS, a).length,
    )[0];
    const title = titleOf(
      note('recurrence_tier_escalated', 'action', {
        careNavigatorId: CN_ID,
        careNavigatorNameSnapshot: name(200),
        flagCode: 'RF-0123456789ABC',
        requiredActionKey: longestTier,
      }),
    );
    expect(title.length).toBeLessThanOrEqual(120);
  });
});

describe('unknown type', () => {
  // @spec NOTIF-TEXT-007
  it('renders "Notification on {entityId}" for a type outside the catalog', () => {
    for (const [type, link] of [
      ['evaluation_teleported', { entityType: 'evaluation', entityId: 'EV-1040', focus: null }],
      ['recurrence_case_archived', { entityType: 'recurrence_case', entityId: RC_ID, focus: null }],
      ['', { entityType: 'evaluation', entityId: 'EV-7', focus: null }],
    ]) {
      expect(NOTIFICATION_TYPES).not.toContain(type);
      const result = render({ id: `NOTIF-${ULID_A}`, type, priority: 'info', params: {}, link, programCode: 'PRG1' });
      expect(result).toEqual({ title: `Notification on ${link.entityId}` });
    }
  });
});

describe('sources of text and labels', () => {
  const sentinelLabels = {
    ...uiLabels,
    STAGE_LABELS: Object.fromEntries(Object.keys(uiLabels.STAGE_LABELS).map((k) => [k, `StageLbl[${k.length}]`])),
    CLASSIFICATION_LABELS: Object.fromEntries(Object.keys(uiLabels.CLASSIFICATION_LABELS).map((k) => [k, `SevLbl[${k.length}]`])),
    REQUIRED_ACTION_LABELS: Object.fromEntries(Object.keys(uiLabels.REQUIRED_ACTION_LABELS).map((k) => [k, `TierLbl[${k.length}]`])),
  };
  const sentinelOptions = { labels: sentinelLabels, formatDateTime };

  // @spec NOTIF-TEXT-008, NOTIF-TEXT-010
  it('renders stage, severity and tier keys through the label maps it is passed', () => {
    expect(titleOf(note('evaluation_submitted', 'action', { evaluationId: 'EV-1040', severity: 'critical' }), sentinelOptions)).toBe(
      'EV-1040 submitted for review: SevLbl[8]',
    );
    expect(titleOf(note('sla_missing_owner', 'action', { evaluationId: 'EV-1040', stageType: 'ops_coaching' }), sentinelOptions)).toBe(
      'Needs an owner: EV-1040 StageLbl[12]',
    );
    expect(titleOf(note('evaluation_reopened', 'action', { evaluationId: 'EV-1040', destination: 'qas_rework' }), sentinelOptions)).toBe(
      'EV-1040 reopened to StageLbl[10] by an Administrator',
    );
    expect(
      titleOf(
        note('recurrence_tier_lowered', 'info', {
          careNavigatorId: CN_ID,
          careNavigatorNameSnapshot: 'Test CN One',
          flagCode: 'RF-04',
          requiredActionKey: 'formal_retraining',
        }),
        sentinelOptions,
      ),
    ).toBe('Required action lowered to TierLbl[17]: Test CN One · RF-04');
  });

  // @spec NOTIF-TEXT-010
  it('renders labels such as "QA Lead Review", never raw keys such as qa_lead_review', () => {
    const title = titleOf(note('sla_overdue', 'action', { evaluationId: 'EV-1040', stageType: 'qa_lead_review', dueAtIso: '2026-10-06T19:00:00.000Z', timezone: 'America/New_York' }));
    expect(title).toBe('Overdue: EV-1040 QA Lead Review');
    expect(title).not.toContain('qa_lead_review');
  });

  // @spec NOTIF-TEXT-008, RECUR-NOTIF-019
  it('builds text only from params, the record IDs and the program code: other fields and undeclared params never appear', () => {
    const stray = {
      title: 'STRAY-TITLE',
      body: 'STRAY-BODY',
      groupKey: 'STRAY-GROUP',
      deduplicationKey: 'STRAY-DEDUP',
      sourceRequestId: 'STRAY-REQUEST',
      actorNameSnapshot: 'STRAY-ACTOR',
      reason: 'STRAY-REASON',
    };
    const strayParams = { mrn: 'MRN-0001234', patientName: 'STRAY-PATIENT', note: 'STRAY-NOTE', comment: 'STRAY-COMMENT', evidence: 'STRAY-EVIDENCE' };
    const samples = [
      note('evaluation_returned_for_rework', 'action', { evaluationId: 'EV-1040', ...strayParams }, stray),
      note('coaching_returned', 'action', { evaluationId: 'EV-1040', ...strayParams }, stray),
      note('recurrence_case_opened', 'action', { careNavigatorId: CN_ID, careNavigatorNameSnapshot: 'Test CN One', flagCode: 'RF-04', requiredActionKey: 'targeted_coaching', ...strayParams }, stray),
      note('recurrence_evidence_logged', 'action', { careNavigatorId: CN_ID, careNavigatorNameSnapshot: 'Test CN One', flagCode: 'RF-04', ...strayParams }, stray),
      note('recurrence_count_reduced', 'info', { careNavigatorId: CN_ID, careNavigatorNameSnapshot: 'Test CN One', flagCode: 'RF-04', count: 2, ...strayParams }, stray),
      note('sla_configuration_request_rejected', 'info', { status: 'rejected', ...strayParams }, stray),
    ];
    for (const sample of samples) {
      const title = titleOf(sample);
      expect(title, sample.type).not.toMatch(/STRAY|MRN|0001234/);
      expect(title, sample.type).not.toContain(CN_ID);
    }
  });

  // @spec RECUR-NOTIF-019
  it('recurrence titles use the Care Navigator display name, flag code, tier label and count', () => {
    const base = { careNavigatorId: CN_ID, careNavigatorNameSnapshot: 'Test CN One', flagCode: 'RF-04' };
    const tier = uiLabels.label(uiLabels.REQUIRED_ACTION_LABELS, 'formal_retraining');
    const opened = titleOf(note('recurrence_case_opened', 'action', { ...base, requiredActionKey: 'formal_retraining' }));
    expect(opened).toContain('Test CN One');
    expect(opened).toContain('RF-04');
    expect(opened).toContain(tier);
    expect(opened).not.toContain('formal_retraining');
    const reduced = titleOf(note('recurrence_count_reduced', 'info', { ...base, count: 2 }));
    expect(reduced).toContain('Test CN One');
    expect(reduced).toContain('RF-04');
    expect(reduced).toMatch(/\b2$/);
  });

  // @spec NOTIF-TEXT-011
  it('words Care Navigator notifications neutrally, in development terms, with no ranking or blame language', () => {
    const base = { careNavigatorId: CN_ID, careNavigatorNameSnapshot: 'Test CN One', flagCode: 'RF-04' };
    const extra = { requiredActionKey: 'targeted_coaching', count: 2 };
    const blame = /\b(fail\w*|poor\w*|bad|worst|lowest|bottom|rank\w*|blame\w*|fault\w*|violat\w*|underperform\w*|offen\w*|guilty|negligen\w*|incompeten\w*|warning|penalt\w*|disciplin\w*)\b/i;
    const cnTypes = [...NOTIFICATION_TYPES.filter((t) => categoryOf(t) === 'recurrence'), 'evaluation_care_navigator_corrected'];
    for (const type of cnTypes) {
      const params = type.startsWith('recurrence_') ? { ...base, ...extra } : { evaluationId: 'EV-1040' };
      const priority = ['recurrence_count_reduced', 'recurrence_tier_lowered', 'recurrence_case_adjusted', 'recurrence_case_resolved', 'evaluation_care_navigator_corrected'].includes(type) ? 'info' : 'action';
      const title = titleOf(note(type, priority, params));
      expect(title, type).not.toMatch(blame);
      expect(title, type).not.toBe(`Notification on ${RC_ID}`);
    }
    const opened = titleOf(note('recurrence_case_opened', 'action', { ...base, requiredActionKey: 'targeted_coaching' }));
    expect(opened).toMatch(/^Recurrence case opened: /);
    expect(opened).toContain(uiLabels.label(uiLabels.REQUIRED_ACTION_LABELS, 'targeted_coaching'));
  });
});
