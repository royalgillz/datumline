// EntityLink: a reference to a record. The URL comes from the route table's
// capability-checked lookup and the router's hrefFor, never built by hand.
// When the reader cannot open the target (or the type is unknown) the same
// label renders as plain text. Human label first, record ID second in
// monospace; a recurrence case with a label shows the label alone, since its
// stored ID belongs only on the case page's metadata line.
import { cn } from './cn.js';
import { resolveEntityHref } from '../shell/routes.js';
import { useRouter } from '../shell/router.jsx';
import { useSession } from '../app/session.jsx';
import { CELL_LINK } from './layout.js';

// @spec UI-DS-PRIM-014, UI-DS-PRIM-015
export function EntityLink({ type, id, focus, extra, label, className, ref, ...props }) {
  const session = useSession();
  const { hrefFor } = useRouter();
  const to = resolveEntityHref({ type, id, focus, extra }, session?.capabilities);
  const shownId = label && type === 'recurrence_case' ? null : id;

  // One inline wrapper, so the space between the label and the ID survives
  // when a caller lays the link out as a flex container (a flex container
  // drops whitespace-only text between its items).
  const content = (
    <span>
      {label ? <span>{label}</span> : null}
      {label && shownId ? ' ' : null}
      {shownId ? <span className="font-mono text-muted">{shownId}</span> : null}
    </span>
  );

  if (!to) {
    return (
      <span ref={ref} {...props} className={cn(className)}>
        {content}
      </span>
    );
  }
  return (
    <a
      ref={ref}
      href={hrefFor(to)}
      {...props}
      className={cn(CELL_LINK, className)}
    >
      {content}
    </a>
  );
}
