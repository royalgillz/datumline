import { PageHeader } from '../../ui/PageHeader.jsx';
import { TERM_COLUMNS } from '../../ui/layout.js';
import { RouteTitle } from '../RouteTitle.jsx';

function Pairs({ values }) {
  const keys = Object.keys(values ?? {});
  if (keys.length === 0) return <span className="text-muted">None</span>;
  return (
    <ul className="flex flex-col gap-1">
      {keys.map((key) => (
        <li key={key} className="font-mono">
          <span>{key}</span>
          <span className="text-muted"> = </span>
          <span className="break-all">{String(values[key])}</span>
        </li>
      ))}
    </ul>
  );
}

/** "Arrives in slice {slice}: {screen}", from the route entry's `slice` and `screen`. */
export function arrivalText(route) {
  if (!route || route.slice == null || !route.screen) return '';
  return `Arrives in slice ${route.slice}: ${route.screen}`;
}

/**
 * The page for a route whose screen has not shipped: the route title as the
 * page's h1 (a record ID in it in monospace), the build slice that delivers
 * the screen, and the route ID, params and query the route passes on.
 * @spec UI-NAV-DEV-010, UI-NAV-ROUTE-035, UI-DS-STYLE-003
 */
export function PlaceholderPage({ route, match, record }) {
  const params = match?.params ?? {};
  const query = match?.query ?? {};
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={<RouteTitle route={route} params={params} record={record} />} description={arrivalText(route)} />
      <dl className={`${TERM_COLUMNS} max-w-3xl rounded-lg border border-border bg-surface p-5 text-sm`}>
        <dt className="font-medium text-muted">Route ID</dt>
        <dd className="font-mono">{match?.routeId}</dd>
        <dt className="font-medium text-muted">Params</dt>
        <dd>
          <Pairs values={params} />
        </dd>
        <dt className="font-medium text-muted">Query</dt>
        <dd>
          <Pairs values={query} />
        </dd>
      </dl>
    </div>
  );
}
