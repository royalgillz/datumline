// The app shell banner slot (shell-and-navigation design, App Shell: banner
// slot; Save Status and Live Status; Boot and Session States). One UI-DS
// Banner per active shell-level condition, in the design's priority order,
// and nothing else: page-level banners belong to pages. AppShell renders it
// between the top bar and main.
import { Banner } from '../ui/Banner.jsx';
import { Button } from '../ui/Button.jsx';
import { formatDateTime } from '../ui/format.js';
import { label, ROLE_LABELS } from '../ui/labels.js';

const HEALTH_ROUTE = '#/admin/health';

function ReloadButton({ onClick, children = 'Reload' }) {
  return (
    <Button variant="secondary" size={32} onClick={onClick}>
      {children}
    </Button>
  );
}

/**
 * @spec UI-NAV-SHELL-017, UI-NAV-SHELL-018, UI-NAV-LIVE-004, UI-NAV-LIVE-005, UI-NAV-LIVE-006
 * @spec UI-NAV-SYSTEM-001, UI-NAV-SYSTEM-002, UI-NAV-SYSTEM-003, UI-NAV-SYSTEM-004, UI-NAV-SYSTEM-005, UI-NAV-BOOT-031, IAM-CLIENT-008
 */
export function ShellBanners({
  userSwitched,
  systemState,
  refreshing,
  liveStatus,
  pausedSuffix,
  versionMismatch,
  accessUpdated,
  isAdministrator,
  timeZone,
  onReloadAfterSwitch,
  onReload,
  onReloadData,
  onDismissAccessUpdated,
}) {
  const banners = [];

  if (userSwitched) {
    const name = userSwitched.name || 'another user';
    const role = label(ROLE_LABELS, userSwitched.role);
    banners.push(
      <Banner key="switched" variant="warning" actions={<ReloadButton onClick={onReloadAfterSwitch} />}>
        <p>{`This browser is now signed in as ${name}${role ? ` (${role})` : ''}. Reload to continue as ${name}.`}</p>
      </Banner>,
    );
  }
  if (systemState === 'shutting_down') {
    banners.push(
      <Banner key="restarting" variant="warning">
        <p>Groundline is restarting. Changes cannot be saved until it is back.</p>
      </Banner>,
    );
  }
  if (refreshing) {
    banners.push(
      <Banner key="refreshing" variant="info">
        <p>Updating your workspace</p>
      </Banner>,
    );
  }
  if (liveStatus?.stale) {
    const since = formatDateTime(liveStatus.lastConfirmedAtIso, { timeZone, variant: 'time' }) || 'the last update';
    banners.push(
      <Banner key="paused" variant="warning" actions={<ReloadButton onClick={onReloadData}>Reload data</ReloadButton>}>
        <p>
          {`Live updates paused. Data on screen may be out of date since ${since}.`}
          {pausedSuffix ? ` ${pausedSuffix}` : null}
        </p>
      </Banner>,
    );
  }
  // The caller's onReload runs the unsaved-changes guard before it reloads.
  if (versionMismatch) {
    banners.push(
      <Banner key="version" variant="info" actions={<ReloadButton onClick={onReload} />}>
        <p>A new version of Groundline is available. Save your work, then reload.</p>
      </Banner>,
    );
  }
  if (accessUpdated) {
    banners.push(
      <Banner
        key="access"
        variant="info"
        actions={
          onDismissAccessUpdated ? (
            <Button variant="ghost" size={32} onClick={onDismissAccessUpdated}>
              Dismiss
            </Button>
          ) : null
        }
      >
        <p>Your access has changed. Pages and actions now follow your new access.</p>
      </Banner>,
    );
  }
  if (systemState === 'degraded' && isAdministrator) {
    banners.push(
      <Banner key="degraded" variant="warning">
        <p>
          {'Groundline is running in a degraded state. '}
          <a href={HEALTH_ROUTE} className="text-brand underline underline-offset-4 hover:decoration-2">
            Open System health
          </a>
        </p>
      </Banner>,
    );
  }

  if (banners.length === 0) return null;
  return <div className="flex flex-col gap-2 px-4 pt-4 lg:px-6 print:hidden">{banners}</div>;
}
