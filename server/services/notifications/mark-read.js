// NOTIF's read-state action handlers (notifications design: Read API).
// DATA's action entry has already checked the body schema, the declared
// `notifications.read` permission and, for `markRead`, visibility through
// `iam.canSee` (only the recipient sees a notification, so anyone else gets
// 404) and `baseVersion`. Both actions are audit-exempt, so they commit
// without an audit event, and a run that changes no record commits nothing.
// Test data only: no record and no PHI here.

import { AppError } from '../../http/errors.js';

/**
 * An unread notification gets `readAtIso = tx.now`; an already-read one is
 * returned unchanged with no write, so the entry commits nothing.
 * @spec NOTIF-API-010, NOTIF-API-011, NOTIF-API-017, NOTIF-API-018, NOTIF-MODEL-027
 */
export async function markReadHandler(tx, { record }) {
  if (record.readAtIso === null) await tx.update('notifications', record.id, { ...record, readAtIso: tx.now });
  return { primary: { collection: 'notifications', id: record.id } };
}

/**
 * Marks read every unread notification of the caller whose `id` is at or
 * before `upToNotificationId` in ID order (NOTIF IDs are ULIDs, so ID order
 * is commit order), at the versions it reads, with no per-item baseVersion.
 * The watermark must be one of the caller's own notifications.
 * @spec NOTIF-API-012, NOTIF-API-013, NOTIF-API-014, NOTIF-API-015, NOTIF-API-019, NOTIF-ERR-006
 */
export async function markAllReadHandler(tx, { input, actor }) {
  const watermark = input.upToNotificationId;
  // The recipient rule of IAM's scopeFilter and canSee for notifications (IAM-VIS-023).
  const mine = tx.list('notifications', { recipientUserId: actor.userId });
  if (!mine.some((n) => n.id === watermark)) {
    throw new AppError({
      code: 'VALIDATION_FAILED',
      status: 422,
      message: 'Some values need attention.',
      fields: { upToNotificationId: 'Use the ID of one of your notifications.' },
    });
  }
  let markedCount = 0;
  for (const n of mine) {
    if (n.readAtIso !== null || n.id > watermark) continue;
    await tx.update('notifications', n.id, { ...n, readAtIso: tx.now });
    markedCount += 1;
  }
  return { data: { markedCount } };
}
