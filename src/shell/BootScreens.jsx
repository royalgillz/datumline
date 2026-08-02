// The full-page screens of the boot and session states (shell-and-navigation
// design, Boot and Session States; build slice 2): the opening screen
// (CheckingSession), the workspace loading frame with "Still loading"
// (Booting), the LoadFailed and StoreUnavailable full-page errors, IAM's
// browser-switched banner (UserSwitched) and the support line. Every screen
// gets its data through props from App, which reads the boot snapshot; none
// sends a request.
import { useState } from 'react';
import { Copy } from 'lucide-react';
import { BrandMark, BrandTile } from '../ui/BrandMark.jsx';
import { PRODUCT_NAME } from '../ui/brand.js';
import { Banner } from '../ui/Banner.jsx';
import { Button } from '../ui/Button.jsx';
import { Card } from '../ui/Card.jsx';
import { cn } from '../ui/cn.js';
import { DateTime } from '../ui/DateTime.jsx';
import { label, ROLE_LABELS } from '../ui/labels.js';
import { Skeleton } from '../ui/Skeleton.jsx';

// The boot screens render before any bootstrap, so no organization timezone
// is known; their instants are shown in UTC, named, never in the browser zone
// (UI-DS-TZ-006).
const BOOT_TIME_ZONE = 'UTC';

/** A page centred on --bg (the ground of every full-page boot screen). */
function CentredPage({ children }) {
  return <div className="flex min-h-screen items-center justify-center bg-bg px-4 py-8 text-text">{children}</div>;
}

/**
 * The opening screen shown while the session is checked: the colour mark at
 * 48 px and "Opening Groundline" on a --surface card centred on the --bg page.
 * The mark's --accent ground line passes 3:1 on --surface, not on the light
 * --bg, so the colour mark is never drawn directly on the page.
 * @spec UI-NAV-BOOT-002, UI-DS-BRAND-025
 */
export function OpeningScreen() {
  return (
    <CentredPage>
      <Card className="flex min-w-64 flex-col items-center gap-4 px-8 py-8">
        <BrandMark size={48} />
        <p role="status" className="text-h3 text-text">
          Opening Groundline
        </p>
      </Card>
    </CentredPage>
  );
}

/**
 * The Groundline identity of a full-page screen: the colour mark, the product
 * name and, while the tab holds branding, the endorsement line. Placed on a
 * --surface card by its caller (UI-DS-BRAND-025). Never an organization name
 * the tab does not hold (MDATA-READ-026).
 */
export function ProductIdentity({ branding, size = 40 }) {
  const endorsement = branding?.endorsementLine;
  // The 48 px sign-in block sets the name at display size (UI-DS-BRAND-017).
  const nameClass = size >= 48 ? 'text-display' : 'text-h3';
  return (
    <div className="flex items-center gap-3">
      <BrandMark size={size} />
      <div className="flex min-w-0 flex-col">
        <span className={cn(nameClass, 'text-text')}>{PRODUCT_NAME}</span>
        {endorsement ? <span className="text-caption text-muted">{endorsement}</span> : null}
      </div>
    </div>
  );
}

/**
 * "Support: {supportContact}" as plain text, never a link; nothing while the
 * held branding has no non-empty support contact.
 * @spec UI-NAV-BOOT-045, UI-NAV-SIGNIN-020, MDATA-ORG-013
 */
export function SupportLine({ branding, className }) {
  const contact = typeof branding?.supportContact === 'string' ? branding.supportContact.trim() : '';
  if (!contact) return null;
  return <p className={cn('text-sm text-muted', className)}>{`Support: ${contact}`}</p>;
}

/**
 * The shell frame shown while the workspace loads: skeletons and "Loading your
 * workspace", no routed page and no action; after 10 s "Still loading" with
 * Retry and Sign out.
 * @spec UI-NAV-BOOT-007, UI-NAV-BOOT-008, UI-NAV-BOOT-009, UI-NAV-BOOT-041, UI-NAV-SHELL-001
 */
export function WorkspaceLoading({ stillLoading = false, onRetry, onSignOut }) {
  return (
    <div className="flex min-h-screen bg-bg text-text">
      <div className="hidden w-64 shrink-0 flex-col border-r border-border bg-surface lg:flex">
        <div className="flex h-16 items-center gap-3 px-4">
          <BrandTile />
          <span className="text-h3 text-text">{PRODUCT_NAME}</span>
        </div>
        <div className="flex flex-col gap-4 px-4 py-4">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <Skeleton key={i} className="h-6" />
          ))}
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 shrink-0 items-center justify-end gap-3 border-b border-border bg-surface px-4 shadow-e1 lg:px-6">
          <Skeleton className="h-7 w-48 rounded-full" />
          <Skeleton className="size-8 rounded-full" />
        </header>
        <main id="main-content" tabIndex={-1} className="flex min-w-0 flex-1 flex-col gap-6 px-4 py-6 outline-none lg:px-6">
          <p role="status" className="text-h3 text-text">
            Loading your workspace
          </p>
          {stillLoading ? (
            <Banner
              variant="warning"
              title="Still loading"
              actions={
                <>
                  <Button variant="secondary" size={32} onClick={onRetry}>
                    Retry
                  </Button>
                  <Button variant="secondary" size={32} onClick={onSignOut}>
                    Sign out
                  </Button>
                </>
              }
            >
              Your workspace is taking longer than usual to load.
            </Banner>
          ) : null}
          <div className="flex max-w-3xl flex-col gap-3">
            <Skeleton className="h-8 w-64" />
            <Skeleton className="w-96 max-w-full" />
            <Skeleton className="h-40" />
          </div>
        </main>
      </div>
    </div>
  );
}

/** One term and value of an error's details, with whitespace around it so its text never runs into the next. */
function Detail({ term, children }) {
  return (
    <>
      {' '}
      <dt className="text-muted">{term}</dt>{' '}
      <dd className="flex flex-wrap items-center gap-2">{children}</dd>{' '}
    </>
  );
}

/** The request ID with a control that copies it; "Not given" when the response had none. */
function RequestId({ requestId }) {
  const [copied, setCopied] = useState(false);
  if (!requestId) return 'Not given';
  async function copy() {
    try {
      await globalThis.navigator?.clipboard?.writeText(requestId);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <>
      <span className="font-mono">{requestId}</span>
      <Button variant="ghost" size={32} onClick={copy} aria-label="Copy request ID">
        <Copy aria-hidden="true" focusable="false" className="size-4" />
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </>
  );
}

/** The card every full-page error uses: identity, heading, body, details, actions, support line. */
function ErrorPage({ branding, title, children, details, actions }) {
  return (
    <CentredPage>
      <Card className="flex w-full max-w-xl flex-col gap-6 px-6 py-6 sm:px-8">
        <ProductIdentity branding={branding} />
        <div role="alert" className="flex flex-col gap-2">
          <h1 className="text-h2 text-text">{title}</h1>
          {children}
        </div>
        <dl className="grid grid-cols-[max-content_1fr] items-center gap-x-4 gap-y-2 text-sm">{details}</dl>
        <div className="flex flex-wrap gap-2">{actions}</div>
        <SupportLine branding={branding} />
      </Card>
    </CentredPage>
  );
}

/**
 * LoadFailed: "Groundline could not load your workspace", the server's
 * message, the HTTP status, the copyable request ID, the attempt time,
 * Retry, Sign out and the support line. `failure` is the boot snapshot's
 * failure (`atIso` the attempt time).
 * @spec UI-NAV-BOOT-013, UI-NAV-BOOT-041, UI-NAV-BOOT-045, DATA-LOAD-023
 */
export function LoadFailedScreen({ failure, branding, onRetry, onSignOut }) {
  return (
    <ErrorPage
      branding={branding}
      title="Groundline could not load your workspace"
      details={
        <>
          <Detail term="HTTP status">{failure?.status ? failure.status : 'No response'}</Detail>
          <Detail term="Request ID">
            <RequestId requestId={failure?.requestId} />
          </Detail>
          <Detail term="Attempted">
            {failure?.atIso ? <DateTime iso={failure.atIso} timeZone={BOOT_TIME_ZONE} /> : 'Unknown'}
          </Detail>
        </>
      }
      actions={
        <>
          <Button onClick={onRetry}>Retry</Button>
          <Button variant="secondary" onClick={onSignOut}>
            Sign out
          </Button>
        </>
      }
    >
      <p className="text-sm text-text">{failure?.message}</p>
    </ErrorPage>
  );
}

/**
 * StoreUnavailable: "Groundline's data store is unavailable", the server's
 * reason, the HTTP status, the request ID, "Retrying automatically" with the
 * next health check time, Retry (runs the health check at once) and the
 * support line.
 * @spec UI-NAV-BOOT-026, UI-NAV-BOOT-045, DATA-LOAD-023, MDATA-READ-026
 */
export function StoreUnavailableScreen({ failure, nextHealthCheckAtIso, branding, onRetry }) {
  const reason = failure?.details?.reason || failure?.message;
  return (
    <ErrorPage
      branding={branding}
      title="Groundline's data store is unavailable"
      details={
        <>
          <Detail term="HTTP status">{failure?.status ? failure.status : 'No response'}</Detail>
          <Detail term="Request ID">
            <RequestId requestId={failure?.requestId} />
          </Detail>
        </>
      }
      actions={<Button onClick={onRetry}>Retry</Button>}
    >
      <p className="text-sm text-text">{reason}</p>
      <p className="text-sm text-muted">
        Retrying automatically
        {nextHealthCheckAtIso ? (
          <>
            {', next check at '}
            <DateTime iso={nextHealthCheckAtIso} timeZone={BOOT_TIME_ZONE} variant="time" />
          </>
        ) : null}
      </p>
    </ErrorPage>
  );
}

/**
 * IAM's browser-switched banner: "This browser is now signed in as {name}
 * ({role}). Reload to continue as {name}." with Reload. Nothing else is
 * shown or offered while it is up.
 * @spec UI-NAV-BOOT-036, IAM-CLIENT-006
 */
export function UserSwitchedBanner({ user, onReload }) {
  const name = user?.name || 'another user';
  const role = label(ROLE_LABELS, user?.role);
  return (
    <div className="min-h-screen bg-bg px-4 py-6 text-text lg:px-6">
      <Banner
        variant="warning"
        actions={
          <Button variant="secondary" size={32} onClick={onReload}>
            Reload
          </Button>
        }
      >
        <p>{`This browser is now signed in as ${name}${role ? ` (${role})` : ''}. Reload to continue as ${name}.`}</p>
      </Banner>
    </div>
  );
}
