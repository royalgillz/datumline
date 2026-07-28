// The shell preview (development only): the real app shell for a fixture
// signed-in user of one IAM role, at #/dev/shell?role=&theme=&path=, so the
// shell, the navigation definition, the route table, the capability guard and
// entity links are verified for every role before sign-in and the server
// exist. It sends no request to /api and renders no boot state, banner, save
// or live status, bell or search trigger: those render server state and ship
// with the slices that provide it.
import { useLayoutEffect, useMemo } from 'react';
import { ChevronRight } from 'lucide-react';
import { SessionProvider } from '../../app/session.jsx';
import { capabilitiesFor, isRoleKey, ROLE_KEYS } from '../../domain/capabilities.js';
import { PRODUCT_NAME } from '../../ui/brand.js';
import { ROLE_LABELS, label } from '../../ui/labels.js';
import { PageHeader } from '../../ui/PageHeader.jsx';
import { applyTheme } from '../../ui/theme.js';
import { AppShell } from '../AppShell.jsx';
import { Link, PreviewRouterProvider } from '../router.jsx';
import { buildQuery } from '../routes.js';
import { SkipLink } from '../SkipLink.jsx';
import { SIGN_OUT_UNAVAILABLE_IN_PREVIEW } from '../UserMenu.jsx';
import { SHELL_FIXTURE_BRANDING, SHELL_FIXTURE_USERS } from './fixtures.js';

const PREVIEW_TITLE = 'Shell preview';
const PREVIEW_PATH = '#/dev/shell';
const PREVIEW_SIGN_OUT = Object.freeze({ unavailableReason: SIGN_OUT_UNAVAILABLE_IN_PREVIEW });

/** "dark" for theme=dark, otherwise "light" (the default). */
function previewTheme(query) {
  return query?.theme === 'dark' ? 'dark' : 'light';
}

/**
 * The page for a missing or unknown role: the h1 "Shell preview" and one link
 * per IAM role key, labelled from ROLE_LABELS, keeping theme and path. Apart
 * from the skip link it holds no other link.
 * @spec UI-NAV-DEV-006
 */
function RolePicker({ query }) {
  useLayoutEffect(() => {
    document.title = `${PREVIEW_TITLE} · ${PRODUCT_NAME}`;
  }, []);
  const keep = { theme: query?.theme, path: query?.path };
  return (
    <div className="min-h-screen bg-bg text-text">
      <SkipLink />
      <main id="main-content" tabIndex={-1} className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-8 outline-none lg:px-6">
        <PageHeader
          title={PREVIEW_TITLE}
          description="The real app shell for a fixture signed-in user. Choose a role to open it."
        />
        <nav aria-label="Roles">
          <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
            {ROLE_KEYS.map((role) => (
              <li key={role} className="relative">
                <Link
                  to={`${PREVIEW_PATH}${buildQuery({ ...keep, role })}`}
                  className="flex min-h-10 items-center px-4 py-3 pr-12 font-medium text-brand hover:bg-bg hover:underline hover:underline-offset-4"
                >
                  {label(ROLE_LABELS, role)}
                </Link>
                {/* Decorative, outside the link so the link holds only its label. */}
                <ChevronRight
                  aria-hidden="true"
                  focusable="false"
                  className="pointer-events-none absolute top-1/2 right-4 size-4 -translate-y-1/2 text-muted"
                />
              </li>
            ))}
          </ul>
        </nav>
      </main>
    </div>
  );
}

/**
 * The session the preview provides for a role key: the fixture user,
 * capabilitiesFor(role) from IAM's matrix, and the fixture branding and
 * environment.
 */
function fixtureSession(role) {
  const { organizationName, endorsementLine, environmentName } = SHELL_FIXTURE_BRANDING;
  return {
    user: SHELL_FIXTURE_USERS[role],
    capabilities: capabilitiesFor(role),
    branding: { organizationName, endorsementLine },
    environmentName,
  };
}

/**
 * The shell preview at #/dev/shell?role=&theme=&path=. `query` holds the
 * decoded parameters of the preview hash. The theme parameter is applied to
 * <html> through applyTheme whatever the dark-theme gate, and never stored.
 * The route lives in `path` (#/work by default): PreviewRouterProvider
 * resolves it through the real route table, RoutedPage and capability guard,
 * and every navigation inside the preview rewrites only `path`.
 * @spec UI-NAV-DEV-001, UI-NAV-DEV-003, UI-NAV-DEV-004, UI-NAV-DEV-005, UI-NAV-DEV-006, UI-NAV-DEV-007, UI-NAV-DEV-008, UI-NAV-DEV-009, UI-NAV-DEV-011, UI-NAV-DEV-012
 */
export function ShellPreview({ query = {} }) {
  const theme = previewTheme(query);
  const role = isRoleKey(query.role) ? query.role : null;
  const session = useMemo(() => (role ? fixtureSession(role) : null), [role]);

  useLayoutEffect(() => {
    applyTheme(theme);
  }, [theme]);

  if (!session) return <RolePicker query={query} />;
  return (
    <SessionProvider value={session}>
      <PreviewRouterProvider param="path">
        <AppShell signOut={PREVIEW_SIGN_OUT} />
      </PreviewRouterProvider>
    </SessionProvider>
  );
}
