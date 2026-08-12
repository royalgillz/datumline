// Closed work items in the bell and the notification center (sub-slice 11b,
// shell carry-overs; shell design, Bell and Center: "Closed work";
// notifications design, Decisions row "Closed work items in the center";
// slice-9 C13): a notification whose `workClosedAtIso` is set renders muted
// with its closed reason label and no unread dot, whether or not it was read.
// The bell popover and the center both render rows through NotificationItem,
// so the row is checked here directly.
//
// Spec citation: UI-NAV-BELL-017.
//
// Vitest project 'ui' (jsdom). Test data only: every ID is fictional.
import { render, within } from '@testing-library/react';
import { createElement as h } from 'react';
import { describe, expect, it } from 'vitest';

import { SessionProvider } from '@/app/session.jsx';
import { capabilitiesFor } from '@/domain/capabilities.js';
import { NotificationItem } from '@/shell/NotificationBell.jsx';
import { PreviewRouterProvider } from '@/shell/router.jsx';
import { TooltipProvider } from '@/ui/Tooltip.jsx';

const QA_LEAD = Object.freeze({ id: 'USR-01JA4M3Z8K0000000000000002', name: 'Test QA Lead', role: 'qa_lead', programCodes: ['HAVEN'] });
const NOW = '2026-10-08T16:00:00.000Z';

function notification(extra = {}) {
  return {
    id: 'NOTIF-01JA4M3Z8K0000000000000001',
    version: 1,
    createdAtIso: '2026-10-08T15:00:00.000Z',
    updatedAtIso: '2026-10-08T15:00:00.000Z',
    recipientUserId: QA_LEAD.id,
    type: 'evaluation_submitted',
    category: 'workflow',
    priority: 'action',
    params: { evaluationId: 'EV-1041', severity: 'high' },
    link: { entityType: 'evaluation', entityId: 'EV-1041', focus: 'decision' },
    programCode: 'HAVEN',
    groupKey: 'evaluation:EV-1041',
    workKey: null,
    workClosedAtIso: null,
    workClosedReason: null,
    readAtIso: null,
    linkAvailable: true,
    ...extra,
  };
}

function renderItem(item) {
  return render(
    h(
      SessionProvider,
      { user: QA_LEAD, capabilities: capabilitiesFor('qa_lead'), state: 'ready' },
      h(PreviewRouterProvider, { initialPath: '#/work' }, h(TooltipProvider, null, h(NotificationItem, { notification: item, boot: null, now: NOW }))),
    ),
  );
}

const hasUnreadDot = (container) => within(container).queryByText('Unread') !== null || container.querySelector('.rounded-full.bg-brand') !== null;

describe('closed work items', () => {
  // @spec UI-NAV-BELL-017
  it('shows an unread item whose work closed muted, with its reason and no unread dot', () => {
    const { container } = renderItem(notification({ workClosedReason: 'completed', workClosedAtIso: '2026-10-08T15:40:00.000Z' }));
    expect(within(container).getByText('Done').className).toMatch(/muted/);
    expect(hasUnreadDot(container)).toBe(false);
    const title = container.querySelector('.line-clamp-2');
    expect(title.className).toMatch(/text-muted/);
  });

  // @spec UI-NAV-BELL-017
  it('shows a read closed item the same way', () => {
    const { container } = renderItem(
      notification({ workClosedReason: 'withdrawn', workClosedAtIso: '2026-10-08T15:40:00.000Z', readAtIso: '2026-10-08T15:30:00.000Z' }),
    );
    expect(within(container).getByText('No longer needed')).toBeTruthy();
    expect(hasUnreadDot(container)).toBe(false);
  });

  // @spec UI-NAV-BELL-017
  it('keeps the unread dot on an open item', () => {
    const { container } = renderItem(notification());
    expect(hasUnreadDot(container)).toBe(true);
    expect(container.querySelector('.line-clamp-2').className).not.toMatch(/text-muted/);
  });
});
