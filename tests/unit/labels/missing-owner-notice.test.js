// The missing-owner notice and UI-DS-LABEL-026 (build slice 7, sub-slice 7b,
// area B6; decision G168 in docs/research/slice7/decisions-7.md): wherever
// Groundline text names a missing-owner reason, the wording comes only from
// MISSING_OWNER_REASON_LABELS through label(). The evaluation's SLA section
// is that place (its label() read and the source scans live in
// tests/unit/labels/slice3-label-maps.test.js); NOTIF's missing-owner notice
// names no reason at all, because the `sla_missing_owner` context carries no
// reason key (notifications design, Message Content Rules 5).
//
// Staged under tests/_pending/slice7/unit/labels/; the 7b pre-flight moves it
// to tests/unit/labels/, so the imports below are relative to that place.
//
// Contract choices where no design fixes the detail:
//   - The notification is the record as the read endpoints return it (`type`,
//     `category`, `priority`, `params`, `link`, `programCode`), as
//     tests/domain/notification-text.test.js builds it.
//   - A stray reason key in `params` (one NOTIF's context never writes) and
//     every priority must still give a title with no reason in it, and the
//     renderer must never read MISSING_OWNER_REASON_LABELS.
//
// Vitest project 'ui' (jsdom). Test data only: every ID is synthetic.
import { describe, expect, it } from 'vitest';

import { renderNotification } from '../../../src/domain/notificationText.js';
import { categoryOf } from '../../../src/domain/notificationRules.js';
import { MISSING_OWNER_REASONS } from '../../../src/domain/schemas/sla.js';
import * as uiLabels from '../../../src/ui/labels.js';
import { formatDateTime } from '../../../src/ui/format.js';

const { MISSING_OWNER_REASON_LABELS, STAGE_LABELS, label } = uiLabels;

const EVALUATION_ID = 'EV-1040';
const STAGES = ['qas_submission', 'qas_rework', 'qa_lead_review', 'ops_coaching', 'qa_lead_verification'];
const PRIORITIES = ['action', 'info', 'escalation'];

function missingOwnerNotice(priority, params) {
  return {
    id: 'NOTIF-01JB0000000000000000000000',
    type: 'sla_missing_owner',
    category: categoryOf('sla_missing_owner'),
    priority,
    params,
    link: { entityType: 'evaluation', entityId: EVALUATION_ID, focus: 'sla' },
    programCode: 'HAVEN',
  };
}

/** The UI-DS label module as the browser passes it, recording which maps the renderer reads. */
function recordingLabels() {
  const read = new Set();
  const labels = {};
  for (const name of Object.keys(uiLabels)) {
    Object.defineProperty(labels, name, {
      enumerable: true,
      get() {
        read.add(name);
        return uiLabels[name];
      },
    });
  }
  return { labels, read };
}

describe('the missing-owner notice', () => {
  // @spec UI-DS-LABEL-026
  it('names no missing-owner reason, whatever the stage, priority or a stray reason key in params', () => {
    const reasonTexts = MISSING_OWNER_REASONS.map((key) => label(MISSING_OWNER_REASON_LABELS, key));
    expect(reasonTexts.length).toBeGreaterThan(0);
    for (const stageType of STAGES) {
      for (const priority of PRIORITIES) {
        for (const reason of [undefined, ...MISSING_OWNER_REASONS]) {
          const params = { evaluationId: EVALUATION_ID, stageType, ...(reason ? { missingOwnerReason: reason, reason } : {}) };
          const { labels, read } = recordingLabels();
          const { title } = renderNotification(missingOwnerNotice(priority, params), { labels, formatDateTime });
          const where = `${stageType} ${priority} ${reason ?? 'no reason key'}`;
          expect(title, where).toBe(`Needs an owner: ${EVALUATION_ID} ${label(STAGE_LABELS, stageType)}`);
          for (const text of reasonTexts) expect(title, where).not.toContain(text);
          for (const key of MISSING_OWNER_REASONS) expect(title, where).not.toContain(key);
          expect([...read], where).not.toContain('MISSING_OWNER_REASON_LABELS');
        }
      }
    }
  });
});
