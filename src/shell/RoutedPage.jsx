// The routed page: resolves the router's match to a page, runs the capability
// guard, sets the browser title on every navigation, and adds the record of a
// record route to the user's Recent list.
import { useEffect } from 'react';
import { useSession } from '../app/session.jsx';
import { EvaluationPage } from '../evaluation/EvaluationPage.jsx';
import { RecurrenceCasePage } from '../recurrence/RecurrenceCasePage.jsx';
import { PRODUCT_NAME } from '../ui/brand.js';
import { checkCapability } from './guards.js';
import { NotFoundPage } from './pages/NotFoundPage.jsx';
import { NotPermittedPage } from './pages/NotPermittedPage.jsx';
import { NotificationsPage } from './pages/NotificationsPage.jsx';
import { PlaceholderPage } from './pages/PlaceholderPage.jsx';
import { SearchPage } from './pages/SearchPage.jsx';
import { addRecent } from './recent.js';
import { useCurrentRouteRecord } from './routeRecord.jsx';
import { useRouter } from './router.jsx';
import { NAV_ITEMS, navItemLabel } from './nav.js';
import { documentTitle, matchRoute, routeById } from './routes.js';
import { EvaluationsPage } from '../work/EvaluationTable.jsx';
import { MyWork } from '../work/MyWork.jsx';
import { PipelinePage } from '../work/PipelineBoard.jsx';
import { RecentlyDeleted } from '../work/RecentlyDeleted.jsx';
import { RecurrenceCasesPage } from '../work/RecurrenceCasesPage.jsx';
import { AiAgreementPage } from '../insights/AiAgreementPage.jsx';
import { CareNavigatorDirectoryPage } from '../insights/CareNavigatorDirectoryPage.jsx';
import { CareNavigatorProfilePage } from '../insights/CareNavigatorProfilePage.jsx';
import { DrillPage } from '../insights/DrillPage.jsx';
import { InsightsPage } from '../insights/InsightsPage.jsx';
import { ReportBuilderPage } from '../insights/ReportBuilderPage.jsx';
import { ReportPage } from '../insights/ReportPage.jsx';
import { ReportsPage } from '../insights/ReportsPage.jsx';
import { SlaCompliancePage } from '../insights/SlaCompliancePage.jsx';
import { WeeklyBriefPage } from '../insights/WeeklyBriefPage.jsx';
import { WorkflowMapPage } from '../insights/WorkflowMapPage.jsx';
import { BreachCategoriesPage } from '../governance/BreachCategoriesPage.jsx';
import { BreachCategoryChangeSetPage } from '../governance/BreachCategoryChangeSetPage.jsx';
import { GovernanceInbox } from '../governance/GovernanceInbox.jsx';
import { SlaConfigurationRequestPage } from '../governance/SlaConfigurationRequestPage.jsx';
import { SlaSettingsPage } from '../governance/SlaSettingsPage.jsx';
import { ProgramPage } from '../admin/ProgramPage.jsx';
import { ProgramsPage } from '../admin/ProgramsPage.jsx';
import { SettingsPage } from '../admin/SettingsPage.jsx';
import { AuditHistoryPage } from '../admin/AuditHistoryPage.jsx';
import { SystemHealthPage } from '../admin/SystemHealthPage.jsx';
import { UserPage } from '../admin/UserPage.jsx';
import { UsersPage } from '../admin/UsersPage.jsx';
import { PrintView } from '../evaluation/PrintView.jsx';
import { SetPasswordPage } from './SetPasswordScreen.jsx';

const NOT_FOUND_TITLE = `Page not found · ${PRODUCT_NAME}`;

/**
 * Route ID to page component. Every route renders PlaceholderPage until a
 * build slice registers its screen here. Both evaluation routes render
 * EvaluationPage, so the first-save replace of #/evaluations/new keeps the
 * mounted form.
 * @spec UI-NAV-DEV-010, UI-NAV-ROUTE-027, UI-NAV-ROUTE-028, UI-NAV-GUARD-011, UI-WORK-TABLE-040, UI-NAV-ROUTE-013, UI-WORK-CASES-001, UI-NAV-ROUTE-018, UI-NAV-ROUTE-019, UI-NAV-ROUTE-020, UI-NAV-ROUTE-021, UI-NAV-ROUTE-023, UI-NAV-ROUTE-039, UI-NAV-ROUTE-029
 * @spec UI-NAV-ROUTE-015, UI-NAV-ROUTE-016, UI-NAV-ROUTE-035
 */
export const PAGE_COMPONENTS = Object.freeze({
  notifications: NotificationsPage,
  search: SearchPage,
  work: MyWork,
  pipeline: PipelinePage,
  evaluations: EvaluationsPage,
  'evaluations.new': EvaluationPage,
  evaluation: EvaluationPage,
  careNavigators: CareNavigatorDirectoryPage,
  careNavigator: CareNavigatorProfilePage,
  recurrence: RecurrenceCasesPage,
  recurrenceCase: RecurrenceCasePage,
  insights: InsightsPage,
  'insights.drill': DrillPage,
  'insights.flow': WorkflowMapPage,
  'insights.brief': WeeklyBriefPage,
  reports: ReportsPage,
  report: ReportPage,
  'reports.builder': ReportBuilderPage,
  'sla.compliance': SlaCompliancePage,
  'insights.aiAgreement': AiAgreementPage,
  'sla.settings': SlaSettingsPage,
  governance: GovernanceInbox,
  'governance.slaConfigurationRequest': SlaConfigurationRequestPage,
  'governance.breachCategoryChangeSet': BreachCategoryChangeSetPage,
  breachCategories: BreachCategoriesPage,
  deleted: RecentlyDeleted,
  programs: ProgramsPage,
  program: ProgramPage,
  settings: SettingsPage,
  users: UsersPage,
  user: UserPage,
  audit: AuditHistoryPage,
  'admin.health': SystemHealthPage,
  'evaluation.print': PrintView,
  setPassword: SetPasswordPage,
});

/** The entity type of each record route, for Recent. */
const RECORD_ROUTE_TYPES = Object.freeze({
  evaluation: 'evaluation',
  careNavigator: 'care_navigator',
  recurrenceCase: 'recurrence_case',
  'governance.slaConfigurationRequest': 'sla_configuration_request',
  'governance.breachCategoryChangeSet': 'breach_category_change_set',
  user: 'user',
  program: 'program',
});

/**
 * Adds the reference of an opened record route to the signed-in user's
 * Recent list (only in the booted app, never in the shell preview).
 * @spec UI-NAV-RECENT-001
 */
function useRecentRecord(match, allowed) {
  const { user, boot } = useSession();
  const type = allowed ? RECORD_ROUTE_TYPES[match.routeId] : undefined;
  const id = match.params?.id ?? match.params?.code;
  const userId = boot ? user?.id : undefined;
  useEffect(() => {
    if (userId && type && id) addRecent(userId, { type, id });
  }, [userId, type, id]);
}

// The sidebar items labelled by capability, by the route ID each opens.
const LABELLED_ROUTE_ITEMS = new Map(NAV_ITEMS.filter((item) => item.labelByCapability).map((item) => [matchRoute(item.route).routeId, item]));

/** The tab title of a route a capability-labelled sidebar item opens: the label the reader's sidebar shows. @spec UI-NAV-URL-013 */
function labelledRouteTitle(routeId, capabilities) {
  const item = LABELLED_ROUTE_ITEMS.get(routeId);
  return item ? `${navItemLabel(item, capabilities)} · ${PRODUCT_NAME}` : null;
}

/**
 * The page for the current route: "This page does not exist" for an unknown
 * hash, "This page is not available for your role" for a route the user's
 * capabilities do not permit (no redirect), otherwise the route's page with
 * its params and query. Sets `document.title` on every navigation: "{title}
 * · Datumline" from the route's title(params, record); for a forbidden route
 * from title(params) with no record (none is read); "Page not found ·
 * Datumline" for a hash that names no route. The record is the one the
 * page handed the shell (useRouteRecord), or the `record` prop. A route a
 * capability-labelled sidebar item opens takes that item's resolved label.
 * The page is keyed by the router's form-instance key: a move to another
 * route path mounts a fresh page, a same-form move keeps it.
 * @spec UI-PAGE-PRINT-004, UI-NAV-GUARD-009, UI-NAV-GUARD-011, UI-NAV-URL-013, UI-NAV-ROUTE-012, UI-NAV-ROUTE-004, UI-NAV-ROUTE-030, UI-NAV-GUARD-003, UI-NAV-GUARD-004, UI-NAV-URL-005, UI-NAV-URL-010, UI-NAV-URL-011, UI-NAV-URL-012, UI-NAV-DEV-008, UI-NAV-DEV-010, UI-DS-BRAND-019, UI-DS-A11Y-012, MDATA-ORG-010
 */
export function RoutedPage({ record: recordProp }) {
  const { match, location, formKey } = useRouter();
  const handedRecord = useCurrentRouteRecord();
  const record = recordProp ?? handedRecord;
  const { capabilities } = useSession();
  const route = routeById(match.routeId);
  const outcome = !route ? 'not-found' : checkCapability(match, capabilities);
  useRecentRecord(match, outcome === 'allowed');

  // Every navigation to a route (permitted or forbidden) takes the route's
  // title; a forbidden route reads no record, so its title gets none. A hash
  // that names no route has no route title.
  let title;
  if (outcome === 'not-found') title = NOT_FOUND_TITLE;
  else if (outcome === 'forbidden') title = documentTitle(match);
  else title = labelledRouteTitle(match.routeId, capabilities) ?? documentTitle(match, record);

  useEffect(() => {
    document.title = title;
  }, [title]);

  if (outcome === 'not-found') return <NotFoundPage />;
  // A chrome-less page (the evaluation print view) shows its own guard as a plain page (UI-PAGE-PRINT-004).
  if (outcome === 'forbidden' && route.chrome !== false) return <NotPermittedPage />;
  const Page = PAGE_COMPONENTS[route.id] ?? PlaceholderPage;
  return (
    <Page key={formKey ?? location.path} route={route} match={match} params={match.params} query={match.query} record={recordProp} />
  );
}
