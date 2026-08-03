// The shared layout of the shell's explanatory pages (a route that does not
// exist, a route the user's capabilities do not permit): a centred panel in
// the same form as the design system's EmptyState, with the page's one h1,
// an explanation, and a link (My Work by default) with the primary Button look.
import { House } from 'lucide-react';
import { buttonLinkProps } from '../../ui/Button.jsx';
import { PageHeader } from '../../ui/PageHeader.jsx';
import { Link } from '../router.jsx';

const HOME = '#/work';
const HOME_LABEL = 'Go to My Work';

/**
 * `to` and `linkLabel` replace the default link to My Work (the record guard
 * links back to the route the user came from); `details` goes under the link
 * (the record guard's request ID).
 * @spec UI-NAV-GUARD-007, UI-DS-PRIM-017, UI-NAV-GUARD-012
 */
export function ShellMessage({ icon: Icon, title, children, to = HOME, linkLabel = HOME_LABEL, details = null }) {
  return (
    <div className="flex justify-center py-6 sm:py-12">
      <div className="flex w-full max-w-xl flex-col items-center gap-4 rounded-lg border border-border bg-surface px-6 py-12 text-center sm:px-12">
        <span aria-hidden="true" className="inline-flex size-12 items-center justify-center rounded-full bg-bg text-muted">
          <Icon aria-hidden="true" focusable="false" className="size-6" />
        </span>
        <PageHeader title={title} className="justify-center" />
        {children ? <p className="max-w-prose text-muted">{children}</p> : null}
        <Link to={to} {...buttonLinkProps({ size: 40, className: 'mt-2' })}>
          {/* The home icon marks going home, never the record guard's "Go back" that falls back to My Work. */}
          {to === HOME && linkLabel === HOME_LABEL ? <House aria-hidden="true" focusable="false" className="size-4" /> : null}
          {linkLabel}
        </Link>
        {details}
      </div>
    </div>
  );
}
