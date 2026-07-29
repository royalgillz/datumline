// A route's title as rendered text: the title from the route table's
// title(params, record), with the record ID it carries set in the monospace
// stack. Used by the breadcrumb's current crumb and by the page h1 of the
// placeholder page, so "EV-1034" reads the same way in both.

/**
 * The route parameter value the title shows as a record ID: a title that is
 * the value itself ("EV-1034"), starts with it ("EV-1034 print view") or ends
 * with it ("SLA configuration request SCR-0001"). A title that shows no
 * parameter (a loaded record's name, a fixed page title) has none.
 */
export function recordIdInTitle(title, params) {
  const text = String(title ?? '');
  for (const value of Object.values(params ?? {})) {
    if (typeof value !== 'string' || value === '') continue;
    if (text === value || text.startsWith(`${value} `) || text.endsWith(` ${value}`)) return value;
  }
  return null;
}

/**
 * The route title with its record ID in `font-mono`
 * (`ui-monospace, "Cascadia Mono", Consolas, monospace`).
 * @spec UI-DS-STYLE-003
 */
export function RouteTitle({ route, params, record }) {
  if (!route) return null;
  const title = String(route.title(params ?? {}, record) ?? '');
  const id = recordIdInTitle(title, params);
  if (id === null) return title;
  const at = title === id || title.startsWith(`${id} `) ? 0 : title.length - id.length;
  return (
    <>
      {title.slice(0, at)}
      <span className="font-mono">{id}</span>
      {title.slice(at + id.length)}
    </>
  );
}
