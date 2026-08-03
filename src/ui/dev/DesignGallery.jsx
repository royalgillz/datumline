// The design-system gallery (development only), at #/dev/gallery: the design
// system as built, verified by people and by Playwright before any screen or
// server exists. It sends no request to /api. Its sample values come only from
// galleryFixtures.js (test data). The unknown-key and missing-timezone
// behaviours call console.error by design, so the gallery never renders them;
// unit tests cover them.
import { useLayoutEffect, useState } from 'react';
import { Pencil, MoreHorizontal, Trash2 } from 'lucide-react';
import tokensCss from '../tokens.css?raw';
import { SessionProvider } from '../../app/session.jsx';
import { capabilitiesFor } from '../../domain/capabilities.js';
import { Link } from '../../shell/router.jsx';
import { buildQuery } from '../../shell/routes.js';
import { SidebarHeader } from '../../shell/Sidebar.jsx';
import { SkipLink } from '../../shell/SkipLink.jsx';
import { APP_VERSION, BRAND_ASSETS, PRODUCT_NAME } from '../brand.js';
import { checkTokenPairs, contrastRatio, parseTokens } from '../contrast.js';
import {
  formatBusinessDuration,
  formatDateTime,
  formatLocalDate,
  formatMrn,
  formatScore,
} from '../format.js';
import {
  ACTION_LABELS,
  CLASSIFICATION_LABELS,
  LIVE_STATE_LABELS,
  OUTCOME_LABELS,
  ROLE_LABELS,
  STAGE_LABELS,
  STATUS_LABELS,
  label,
} from '../labels.js';
import { applyTheme } from '../theme.js';
import { TOKEN_PAIRS } from '../tokenPairs.js';
import {
  Banner,
  BrandMark,
  BrandTile,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Checkbox,
  ClassificationBadge,
  Combobox,
  ConfirmDialog,
  DateInput,
  DateTime,
  DateTimeInput,
  Dialog,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  EmptyState,
  Encounter,
  EntityLink,
  Field,
  FlagTag,
  IconButton,
  Input,
  Kbd,
  MrnText,
  PageHeader,
  Popover,
  PopoverContent,
  PopoverTrigger,
  PreservedText,
  RadioGroup,
  RadioGroupItem,
  Score,
  Select,
  SegmentedControl,
  SeverityBadge,
  Sheet,
  Skeleton,
  Spinner,
  StaleMarker,
  StatusPill,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  ThresholdBand,
  TimeInput,
  ToastProvider,
  Tooltip,
  TooltipProvider,
  useToast,
} from '../index.js';
import { SlaChip } from '../SlaChip.jsx';
import { DiffCard } from '../DiffCard.jsx';
import { ScoreBand } from '../ClassificationBadge.jsx';
import { wallClockInZone } from '../DateTimeInput.jsx';
import { Bar, BarChart, CartesianGrid, LabelList, Line, LineChart, ReferenceLine, XAxis, YAxis } from 'recharts';
import { BarValueLabel, ChartArea, ChartFrame, LineEndLabel } from '../charts/ChartFrame.jsx';
import { BulletGraph } from '../charts/BulletGraph.jsx';
import { MetricCard } from '../charts/MetricCard.jsx';
import { Sparkline } from '../charts/Sparkline.jsx';
import { GALLERY_FIXTURES as FX } from './galleryFixtures.js';

// The slash-insert specimen's picker over the fixture snippets: the titles
// holding the query, in fixture order; the text is already rendered, so a
// fixture's unfilled placeholder stays for the user to fill.
// @spec UI-DS-DEV-016
const GALLERY_SLASH_INSERT = Object.freeze({
  getOptions: (query) =>
    FX.snippets
      .filter((snippet) => snippet.title.toLowerCase().includes(query.toLowerCase()))
      .map(({ id, title, text }) => ({ id, title, preview: text })),
  onSelect: (id) => {
    const snippet = FX.snippets.find((candidate) => candidate.id === id);
    return { text: snippet.text, unfilled: [...snippet.unfilled] };
  },
});

const GALLERY_TITLE = 'Design system gallery';
const SHELL_PREVIEW_PATH = '#/dev/shell';

const PARSED_TOKENS = parseTokens(tokensCss);
const HEX_VALUE = /^#[0-9a-fA-F]{3,8}$/;

// Table headers sit on --bg (UI-DS-TOKEN-004).
const TH = 'border-b border-border bg-bg px-3 py-2 text-left align-bottom text-overline uppercase text-muted';
const TD = 'border-b border-border px-3 py-2 align-top text-small';
const LINK = 'inline-flex min-h-6 items-center font-medium text-brand underline underline-offset-4';

const SECTIONS = Object.freeze([
  { id: 'gallery-tokens', title: 'Tokens' },
  { id: 'gallery-typography', title: 'Typography and spacing' },
  { id: 'gallery-brand', title: 'Brand' },
  { id: 'gallery-status', title: 'Status encodings' },
  { id: 'gallery-primitives', title: 'Primitives' },
  { id: 'gallery-charts', title: 'Charts' },
  { id: 'gallery-formatting', title: 'Formatting and labels' },
]);

/** "dark" for theme=dark, otherwise "light" (the default). */
function galleryTheme(query) {
  return query?.theme === 'dark' ? 'dark' : 'light';
}

// ---------------------------------------------------------------------------
// Layout helpers

function GallerySection({ id, title, description, children }) {
  return (
    <section id={id} aria-labelledby={`${id}-heading`} className="flex flex-col gap-6 rounded-lg border border-border bg-surface p-4 sm:p-6">
      <header className="flex flex-col gap-1">
        <h2 id={`${id}-heading`} className="text-h2 text-text">
          {title}
        </h2>
        {description ? <p className="text-muted">{description}</p> : null}
      </header>
      {children}
    </section>
  );
}

// The default classification bands as MDATA stores them (test data).
const GALLERY_BANDS = Object.freeze([
  { key: 'meets_standard', minScore: 85 },
  { key: 'medium', minScore: 75 },
  { key: 'high', minScore: 65 },
  { key: 'critical', minScore: 0 },
]);

function Group({ title, description, children }) {
  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-h3 text-text">{title}</h3>
      {description ? <p className="text-sm text-muted">{description}</p> : null}
      {children}
    </div>
  );
}

function Specimen({ name, description, children }) {
  return (
    <div className="flex flex-col gap-3 border-t border-border pt-6">
      <h3 className="text-h3 text-text">{name}</h3>
      {description ? <p className="text-sm text-muted">{description}</p> : null}
      <div className="flex flex-col gap-4">{children}</div>
    </div>
  );
}

function Row({ caption, children }) {
  return (
    <div className="flex flex-col gap-2">
      {caption ? <p className="text-caption text-muted">{caption}</p> : null}
      <div className="flex flex-wrap items-center gap-3">{children}</div>
    </div>
  );
}

function Table({ caption, columns, children }) {
  // Below the table's minimum width the table scrolls inside its own region
  // (focusable, so keyboard users can scroll it) instead of crushing its
  // columns to a few characters each.
  return (
    <div role="region" aria-label={caption} tabIndex={0} className="overflow-x-auto rounded-sm">
      <table className="w-full min-w-[36rem] border-collapse text-left">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col" className={TH}>
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tokens

function thresholdText(kind) {
  if (kind === 'text') return 'At least 4.5:1';
  if (kind === 'non-text') return 'At least 3:1';
  return 'None';
}

function resultText(result) {
  if (result === 'pass') return 'Pass';
  if (result === 'exempt') return 'Exempt';
  return 'Fail';
}

function resultClass(result) {
  if (result === 'pass') return 'font-medium text-status-success-fg';
  if (result === 'exempt') return 'font-medium text-muted';
  return 'font-medium text-status-danger-fg';
}

/**
 * One swatch per colour token of the active theme with its value, every
 * TOKEN_PAIRS pair of that theme with its ratio, threshold and result, and the
 * data-visualization fills measured against the chart surface.
 * @spec UI-DS-DEV-005
 */
function TokensSection({ theme }) {
  const active = PARSED_TOKENS[theme] ?? {};
  const colours = Object.entries(active).filter(([, value]) => HEX_VALUE.test(String(value).trim()));
  const pairs = checkTokenPairs(
    PARSED_TOKENS,
    TOKEN_PAIRS.filter((pair) => pair.theme === theme),
  );
  const surface = active['--surface'];
  // The data fills only: the chart-chrome tokens --viz-grid and --viz-band are decorative, shown with their pairs.
  const viz = colours.filter(([name]) => name.startsWith('--viz-') && name !== '--viz-grid' && name !== '--viz-band');

  return (
    <GallerySection
      id="gallery-tokens"
      title="Tokens"
      description={`The ${theme} theme's colour tokens as declared in tokens.css, and every declared pair with its measured contrast.`}
    >
      <Group title="Colour tokens">
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {colours.map(([name, value]) => (
            <li key={name} className="flex items-center gap-3 rounded-md border border-border p-2">
              <span
                aria-hidden="true"
                className="size-8 shrink-0 rounded-md border border-border"
                style={{ backgroundColor: `var(${name})` }}
              />
              <span className="flex min-w-0 flex-col">
                <code className="truncate font-mono text-small text-text">{name}</code>
                <span className="font-mono text-small text-muted">{value}</span>
              </span>
            </li>
          ))}
        </ul>
      </Group>

      <Group title="Contrast pairs" description="WCAG 2.2: 4.5:1 for text, 3:1 for non-text; decorative and disabled pairs are exempt.">
        <Table caption={`Token contrast pairs, ${theme} theme`} columns={['Foreground', 'Background', 'Ratio', 'Threshold', 'Result']}>
          {pairs.map((pair) => (
            <tr key={`${pair.fg} ${pair.bg} ${pair.kind}`}>
              <td className={TD}>
                <code className="font-mono">{pair.fg}</code>
              </td>
              <td className={TD}>
                <code className="font-mono">{pair.bg}</code>
              </td>
              <td className={TD}>{pair.ratio === null ? 'Not measurable' : `${pair.ratio.toFixed(2)}:1`}</td>
              <td className={TD}>{thresholdText(pair.kind)}</td>
              <td className={TD}>
                <span className={resultClass(pair.result)}>{resultText(pair.result)}</span>
              </td>
            </tr>
          ))}
        </Table>
      </Group>

      <Group title="Data-visualization fills" description="Each classification fill on the chart surface (--surface), at least 3:1.">
        <ul className="flex flex-col gap-2 rounded-md border border-border bg-surface p-4">
          {viz.map(([name, value]) => (
            <li key={name} className="flex flex-wrap items-center gap-3">
              <span aria-hidden="true" className="h-4 w-24 shrink-0 rounded" style={{ backgroundColor: `var(${name})` }} />
              <code className="font-mono text-small">{name}</code>
              <span className="text-small text-muted tabular-nums">
                {surface ? `${contrastRatio(value, surface).toFixed(2)}:1 on --surface` : 'Not measurable'}
              </span>
            </li>
          ))}
        </ul>
      </Group>
    </GallerySection>
  );
}

// ---------------------------------------------------------------------------
// Typography and spacing

const TYPE_SCALE = Object.freeze([
  { name: 'display', className: 'text-display', size: 30, lineHeight: 36, weight: 600, use: 'KPI values' },
  { name: 'h1', className: 'text-h1', size: 24, lineHeight: 32, weight: 600, use: 'Page title' },
  { name: 'h2', className: 'text-h2', size: 18, lineHeight: 28, weight: 600, use: 'Section and card titles' },
  { name: 'h3', className: 'text-h3', size: 15, lineHeight: 22, weight: 600, use: 'Sub-sections' },
  { name: 'body', className: 'text-body', size: 14, lineHeight: 20, weight: 400, use: 'Body text' },
  { name: 'body-strong', className: 'text-body-strong', size: 14, lineHeight: 20, weight: 500, use: 'Emphasis and labels' },
  { name: 'small', className: 'text-small', size: 13, lineHeight: 18, weight: 400, use: 'Table cells and metadata' },
  { name: 'caption', className: 'text-caption', size: 12, lineHeight: 16, weight: 500, use: 'Badges and captions' },
  { name: 'nav label', className: 'nav-label', size: 12, lineHeight: 16, weight: 500, use: 'Sidebar group labels only (uppercase, +0.04em)' },
  { name: 'overline', className: null, size: 11, lineHeight: 16, weight: 600, use: 'Table headers only' },
]);

const SPACING_SCALE = Object.freeze([4, 8, 12, 16, 20, 24, 32, 40, 48, 64]);

const RADIUS_SCALE = Object.freeze([
  { name: 'Controls (small)', value: '4 px', className: 'rounded' },
  { name: 'Inputs and buttons', value: '6 px', className: 'rounded-md' },
  { name: 'Cards, popovers and menus', value: '8 px', className: 'rounded-lg' },
  { name: 'Dialogs and sheets', value: '12 px', className: 'rounded-xl' },
  { name: 'Pills', value: 'full', className: 'rounded-full' },
]);

const ELEVATION_SCALE = Object.freeze([
  { name: 'e0', use: 'Cards: a border, no shadow', className: 'shadow-e0' },
  { name: 'e1', use: 'Sticky header', className: 'shadow-e1' },
  { name: 'e2', use: 'Popovers, menus and toasts', className: 'shadow-e2' },
  { name: 'e3', use: 'Dialogs and sheets', className: 'shadow-e3' },
]);

const CONTROL_HEIGHTS = Object.freeze([
  { name: 'compact', height: 32 },
  { name: 'default', height: 36 },
  { name: 'touch', height: 40 },
]);

/**
 * The type scale with size, line height and weight, tabular numbers, the ID
 * font, and the spacing, radius, elevation and control-height scales.
 * @spec UI-DS-DEV-006
 */
function TypographySection() {
  return (
    <GallerySection id="gallery-typography" title="Typography and spacing">
      <Group title="Type scale" description="Inter Variable, self-hosted. The overline style is the header row of every table.">
        <Table caption="Type scale" columns={['Style', 'Size / line height / weight', 'Use', 'Sample']}>
          {TYPE_SCALE.map((style) => (
            <tr key={style.name}>
              <td className={TD}>
                <code className="font-mono">{style.name}</code>
              </td>
              <td className={TD}>{`${style.size} px / ${style.lineHeight} px / ${style.weight}`}</td>
              <td className={TD}>{style.use}</td>
              <td className={TD}>
                {style.className ? (
                  <span className={style.className}>Groundline 2026</span>
                ) : (
                  <span className="text-muted">Shown in the header row of this table</span>
                )}
              </td>
            </tr>
          ))}
        </Table>
      </Group>

      <Group title="Numbers and IDs">
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-[max-content_1fr] sm:gap-x-6">
          <dt className="font-medium text-muted">Tabular numbers</dt>
          <dd>
            <Score value={FX.scores.scored} />
            <span className="text-muted"> and </span>
            <span className="tabular-nums">{formatBusinessDuration(FX.durations.mediumMinutes)}</span>
            <span className="text-muted"> (tabular-nums: digits share one width)</span>
          </dd>
          <dt className="font-medium text-muted">ID font</dt>
          <dd className="flex flex-wrap items-center gap-3">
            <span className="font-mono">{FX.records.evaluationId}</span>
            <code className="text-small text-muted">ui-monospace, &quot;Cascadia Mono&quot;, Consolas, monospace</code>
          </dd>
        </dl>
      </Group>

      <Group title="Spacing" description="A 4 px base: gaps and padding use only these values.">
        <Table caption="Spacing scale" columns={['Value', 'Sample']}>
          {SPACING_SCALE.map((value) => (
            <tr key={value}>
              <td className={TD}>{`${value} px`}</td>
              <td className={TD}>
                <span aria-hidden="true" className="block h-3 rounded bg-brand" style={{ width: value }} />
              </td>
            </tr>
          ))}
        </Table>
      </Group>

      <Group title="Radius">
        <Table caption="Radius scale" columns={['Used for', 'Radius', 'Sample']}>
          {RADIUS_SCALE.map((radius) => (
            <tr key={radius.value}>
              <td className={TD}>{radius.name}</td>
              <td className={TD}>{radius.value}</td>
              <td className={TD}>
                <span aria-hidden="true" className={`block h-8 w-16 border border-control bg-brand-subtle ${radius.className}`} />
              </td>
            </tr>
          ))}
        </Table>
      </Group>

      <Group title="Elevation">
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {ELEVATION_SCALE.map((level) => (
            <li key={level.name} className={`flex flex-col gap-1 rounded-lg border border-border bg-surface p-4 ${level.className}`}>
              <span className="font-mono text-body-strong">{level.name}</span>
              <span className="text-small text-muted">{level.use}</span>
            </li>
          ))}
        </ul>
      </Group>

      <Group title="Control heights">
        <Table caption="Control heights" columns={['Name', 'Height', 'Sample']}>
          {CONTROL_HEIGHTS.map((control) => (
            <tr key={control.name}>
              <td className={TD}>{control.name}</td>
              <td className={TD}>{`${control.height} px`}</td>
              <td className={TD}>
                <Button variant="secondary" size={control.height}>
                  {`Button, ${control.name}`}
                </Button>
              </td>
            </tr>
          ))}
        </Table>
      </Group>
    </GallerySection>
  );
}

// ---------------------------------------------------------------------------
// Brand

const BRAND_SESSION = Object.freeze({
  user: null,
  capabilities: Object.freeze([]),
  branding: FX.branding,
  environmentName: null,
});

/**
 * The mark at 48 px, the mono mark in its tile in an expanded and a collapsed
 * sidebar header with a sample endorsement line, the favicon geometry at
 * 16 px, the app icon, PRODUCT_NAME and APP_VERSION.
 * @spec UI-DS-DEV-007
 */
function BrandSection() {
  return (
    <GallerySection id="gallery-brand" title="Brand">
      <div className="grid gap-6 lg:grid-cols-2">
        <Group title="BrandMark" description="The G1 Ground Wave mark at 48 px, colour tone.">
          <div className="flex items-center gap-4">
            <BrandMark size={48} label={`${PRODUCT_NAME} mark`} />
            <span className="text-small text-muted">48 px</span>
          </div>
        </Group>
        <Group title="Favicon geometry" description="Below 24 px the mark is drawn with the favicon geometry.">
          <div className="flex items-center gap-4">
            <BrandMark size={16} label={`${PRODUCT_NAME} mark, favicon geometry`} />
            <span className="text-small text-muted">16 px</span>
          </div>
        </Group>
        <Group title="BrandTile in the sidebar header" description="The 24 px mono mark in its 32 px tile.">
          <SessionProvider value={BRAND_SESSION}>
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <span className="text-caption text-muted">Expanded</span>
                <div className="w-64 rounded-md border border-border bg-surface">
                  <SidebarHeader />
                </div>
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-caption text-muted">Collapsed</span>
                <div className="w-16 rounded-md border border-border bg-surface">
                  <SidebarHeader collapsed />
                </div>
              </div>
              <div className="flex items-center gap-3">
                <BrandTile label={`${PRODUCT_NAME} mark, mono tile`} />
                <span className="text-small text-muted">BrandTile alone</span>
              </div>
            </div>
          </SessionProvider>
        </Group>
        <Group title="App icon and identity">
          <div className="flex items-center gap-4">
            <img src={BRAND_ASSETS.appIcon} width={64} height={64} alt={`${PRODUCT_NAME} app icon`} className="rounded-xl" />
            <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
              <dt className="text-muted">PRODUCT_NAME</dt>
              <dd className="font-medium">{PRODUCT_NAME}</dd>
              <dt className="text-muted">APP_VERSION</dt>
              <dd className="font-mono">{APP_VERSION}</dd>
            </dl>
          </div>
        </Group>
      </div>
    </GallerySection>
  );
}

// ---------------------------------------------------------------------------
// Status encodings

const STATUS_KEYS = Object.freeze(Object.keys(STATUS_LABELS));
const CLASSIFICATION_KEYS = Object.freeze(Object.keys(CLASSIFICATION_LABELS));

const SLA = FX.sla;
const SLA_METER_SPECIMENS = Object.freeze([
  { key: 'on-track', attempt: SLA.open, now: SLA.now.onTrack },
  { key: 'due-soon', attempt: SLA.open, now: SLA.now.dueSoon },
  { key: 'overdue', attempt: SLA.open, now: SLA.now.overdue },
  { key: 'follow-up', attempt: SLA.open, now: SLA.now.followUp },
]);
const SLA_TEXT_SPECIMENS = Object.freeze([
  { key: 'not-started', attempt: null, now: SLA.now.onTrack },
  ...SLA_METER_SPECIMENS,
  { key: 'escalated', attempt: SLA.qaLeadStage, now: SLA.now.followUp },
  { key: 'unassigned', attempt: SLA.unassigned, now: SLA.now.dueSoon },
  { key: 'met', attempt: SLA.met, now: SLA.now.later },
  { key: 'missed', attempt: SLA.missed, now: SLA.now.later },
  { key: 'withdrawn', attempt: SLA.withdrawn, now: SLA.now.later },
]);

/**
 * ClassificationBadge per classification and "Not classified", SeverityBadge
 * with and without the override, StatusPill per status, both FlagTags, and
 * SlaChip in every state of its table plus the allowance meter variant, each
 * at a fixed now.
 * @spec UI-DS-DEV-008, UI-DS-DEV-014
 */
function StatusSection() {
  return (
    <GallerySection id="gallery-status" title="Status encodings">
      <Group title="ClassificationBadge">
        <div className="flex flex-wrap items-center gap-3">
          {CLASSIFICATION_KEYS.map((key) => (
            <ClassificationBadge key={key} classification={key} />
          ))}
          <ClassificationBadge classification={null} />
        </div>
      </Group>
      <Group title="SeverityBadge">
        <div className="flex flex-wrap items-center gap-3">
          <SeverityBadge severity="high" />
          <SeverityBadge severity="critical" criticalFailureOverride />
        </div>
      </Group>
      <Group title="StatusPill" description="Long form, then the short form used in dense lists.">
        <div className="flex flex-wrap items-center gap-3">
          {STATUS_KEYS.map((key) => (
            <StatusPill key={key} status={key} />
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {STATUS_KEYS.map((key) => (
            <StatusPill key={key} status={key} short />
          ))}
        </div>
      </Group>
      <Group title="FlagTag">
        <div className="flex flex-wrap items-center gap-3">
          <FlagTag {...FX.flags.redFlag} />
          <FlagTag {...FX.flags.criticalFailure} />
        </div>
      </Group>
      <Group title="SlaChip" description="Every state, each at a fixed now; hover a chip for its deadline. The meter variant adds the allowance used.">
        <div className="flex flex-wrap items-center gap-3">
          {SLA_TEXT_SPECIMENS.map(({ key, attempt, now }) => (
            <SlaChip key={key} attempt={attempt} now={now} />
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {SLA_METER_SPECIMENS.map(({ key, attempt, now }) => (
            <SlaChip key={key} attempt={attempt} now={now} variant="meter" />
          ))}
        </div>
      </Group>
    </GallerySection>
  );
}

// ---------------------------------------------------------------------------
// Primitives

function ToastButtons() {
  const { toast } = useToast();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="secondary" onClick={() => toast({ variant: 'success', title: 'Draft saved' })}>
        Show success toast
      </Button>
      <Button variant="secondary" onClick={() => toast({ variant: 'info', title: 'Live updates paused' })}>
        Show info toast
      </Button>
      <Button
        variant="secondary"
        onClick={() => toast({ variant: 'error', title: 'Draft not saved', description: FX.text.errorMessage })}
      >
        Show error toast
      </Button>
    </div>
  );
}

function DialogSpecimen() {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={<Button variant="secondary">Open dialog</Button>}
      title="Edit encounter"
      description="Change the encounter's call type. Nothing is saved in the gallery."
      footer={
        <>
          <Button variant="secondary" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button onClick={() => setOpen(false)}>Save encounter</Button>
        </>
      }
    >
      <Field label="Call type">
        <Input defaultValue={FX.options.encounterTypes[0].label} />
      </Field>
    </Dialog>
  );
}

function SheetSpecimen() {
  const [open, setOpen] = useState(false);
  return (
    <Sheet
      open={open}
      onOpenChange={setOpen}
      trigger={<Button variant="secondary">Open sheet</Button>}
      title="Edit breach category"
      description="Side panel editing keeps the list in view."
      footer={
        <>
          <Button variant="secondary" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button onClick={() => setOpen(false)}>Save category</Button>
        </>
      }
    >
      <Field label="Category name" required>
        <Input defaultValue={FX.text.breachCategoryName} />
      </Field>
      <Field label="Description">
        <Textarea defaultValue={FX.text.coachingNote} />
      </Field>
    </Sheet>
  );
}

function PreservedTextSpecimen() {
  const [round, setRound] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) {
    return (
      <div>
        <Button
          variant="secondary"
          onClick={() => {
            setRound((n) => n + 1);
            setDismissed(false);
          }}
        >
          Show the preserved text again
        </Button>
      </div>
    );
  }
  return (
    <PreservedText
      key={round}
      title="Your coaching notes were not sent"
      text={FX.text.preserved}
      onDismiss={() => setDismissed(true)}
    />
  );
}

const CARE_NAVIGATOR_OPTIONS = Object.freeze(
  FX.people.careNavigators.map((name, index) => ({ value: `cn-${index + 1}`, label: name })),
);

// The DiffCard specimen's rows, built from the fixture values as a consumer builds them: two changed, three unchanged.
const [ENCOUNTER_BEFORE, ENCOUNTER_AFTER] = FX.options.encounterTypes;
const [OUTCOME_AFTER, OUTCOME_BEFORE] = FX.options.outcomes;
const DIFF_ROWS = Object.freeze([
  { key: 'content.encounterType', label: 'Encounter type', before: ENCOUNTER_BEFORE.label, after: ENCOUNTER_AFTER.label, changed: true },
  { key: 'content.results.R1.rating', label: 'Item outcome', before: OUTCOME_BEFORE.label, after: OUTCOME_AFTER.label, changed: true },
  { key: 'content.careNavigatorId', label: 'Care Navigator', before: FX.people.careNavigators[0], after: FX.people.careNavigators[0], changed: false },
  { key: 'content.breachCategory', label: 'Breach category', before: FX.text.breachCategoryName, after: FX.text.breachCategoryName, changed: false },
  { key: 'content.overallComment', label: 'Overall comment', before: FX.text.coachingNote, after: FX.text.coachingNote, changed: false },
]);

// The pinned outcome rows and one rubric group of the version comparison (test data).
const DIFF_PINNED = Object.freeze([
  { key: 'score', label: 'Score', before: '76.0%', after: '88.0%', changed: true },
  { key: 'classification', label: 'Classification', before: 'Medium', after: 'Meets Standard', changed: true },
]);
const DIFF_GROUPS = Object.freeze([{ key: 'R1', label: 'R1 Greeting', rowKeys: ['content.results.R1.rating'] }]);

const ENTITY_SESSION = Object.freeze({
  user: null,
  capabilities: capabilitiesFor(FX.records.viewerRole),
  branding: null,
  environmentName: null,
});

/** Now and one year ahead as wall-clock bounds in `timeZone` (the proposal forms' "At a time" activation). */
function futureBounds(timeZone) {
  const clock = wallClockInZone(undefined, timeZone);
  if (!clock) return {};
  const [year, monthDay] = [Number(clock.date.slice(0, 4)), clock.date.slice(5)];
  // February 29 has no date a year later: the bound falls back to February 28.
  const later = `${year + 1}-${monthDay === '02-29' ? '02-28' : monthDay}`;
  return { min: `${clock.date}T${clock.time}`, max: `${later}T${clock.time}` };
}

/**
 * Every primitive exported by src/ui/index.js in its variants, sizes and
 * states, with every overlay openable from a trigger.
 * @spec UI-DS-DEV-009, UI-DS-DEV-017
 */
function PrimitivesSection() {
  const [view, setView] = useState(FX.options.views[0].value);
  const [sortBy, setSortBy] = useState('due');
  const longNote = FX.text.longNoteSentence.repeat(FX.text.longNoteRepeat);
  const { timeZone } = FX;
  const { sampleIso, nowIso, nextDeadlineIso } = FX.instants;
  const activationBounds = futureBounds(timeZone);

  return (
    <GallerySection
      id="gallery-primitives"
      title="Primitives"
      description="Every export of src/ui/index.js. Classes compose with cn(), so caller classes override defaults."
    >
      <Specimen name="Button" description="Variants primary, secondary, ghost, danger and link; sizes 32, 36 and 40; type button by default.">
        <Row caption="Variants">
          <Button variant="primary">Primary</Button>
          <Button variant="secondary">Secondary</Button>
          <Button variant="ghost">Ghost</Button>
          <Button variant="danger">Danger</Button>
          <Button variant="link">Link</Button>
        </Row>
        <Row caption="Sizes">
          <Button size={32}>Size 32</Button>
          <Button size={36}>Size 36</Button>
          <Button size={40}>Size 40</Button>
        </Row>
        <Row caption="States: loading, unavailable with a reason, disabled">
          <Button loading>Submitting</Button>
          <Button variant="secondary" disabledReason="Complete the required fields first">
            Submit for review
          </Button>
          <Button variant="secondary" disabled>
            Disabled
          </Button>
        </Row>
      </Specimen>

      <Specimen name="IconButton" description="An icon-only button; it requires an aria-label that names its action.">
        <Row caption="Sizes 32, 36 and 40">
          <IconButton aria-label="Edit draft" size={32}>
            <Pencil aria-hidden="true" focusable="false" className="size-4" />
          </IconButton>
          <IconButton aria-label="More actions" size={36} variant="secondary">
            <MoreHorizontal aria-hidden="true" focusable="false" className="size-4" />
          </IconButton>
          <IconButton aria-label="Delete draft" size={40} variant="danger">
            <Trash2 aria-hidden="true" focusable="false" className="size-5" />
          </IconButton>
        </Row>
        <Row caption="States: loading, unavailable with a reason, disabled">
          <IconButton aria-label="Saving draft" variant="secondary" loading>
            <Pencil aria-hidden="true" focusable="false" className="size-4" />
          </IconButton>
          <IconButton aria-label="Delete draft (unavailable)" variant="secondary" disabledReason="Only the draft's author can delete it">
            <Trash2 aria-hidden="true" focusable="false" className="size-4" />
          </IconButton>
          <IconButton aria-label="Edit draft (disabled)" variant="secondary" disabled>
            <Pencil aria-hidden="true" focusable="false" className="size-4" />
          </IconButton>
        </Row>
      </Specimen>

      <Specimen name="Spinner and Skeleton" description="Skeletons only while a first load is pending, never in place of an error.">
        <Row>
          <Spinner label="Loading evaluations" />
          <span className="text-small text-muted">Spinner with a label (a polite status)</span>
        </Row>
        <div className="flex max-w-md flex-col gap-2">
          <Skeleton className="w-3/4" />
          <Skeleton />
          <Skeleton className="w-1/2" />
        </div>
      </Specimen>

      <Specimen name="Card" description="CardHeader, CardTitle, CardDescription, CardContent and CardFooter.">
        <Card className="max-w-xl">
          <CardHeader>
            <CardTitle>Evaluation summary</CardTitle>
            <CardDescription>Header padding 16 by 20 with a divider; content padding 20.</CardDescription>
          </CardHeader>
          <CardContent>
            <p>
              <EntityLink type="evaluation" id={FX.records.evaluationId} label={FX.records.evaluationLabel} className={LINK} />
            </p>
          </CardContent>
          <CardFooter>
            <Button size={32} variant="secondary">
              Open evaluation
            </Button>
          </CardFooter>
        </Card>
      </Specimen>

      <Specimen
        name="PageHeader"
        description="The page's one h1 with an optional count, description and actions. The header at the top of this page is a PageHeader."
      />

      <Specimen name="Field, Label, FieldHint and FieldError" description="Field gives its control an id, aria-describedby, aria-invalid and aria-required (useField reads the context).">
        <div className="flex max-w-md flex-col gap-4">
          <Field label="Program code">
            <Input defaultValue={FX.records.programCode} />
          </Field>
          <Field label="Work email" hint="The address the account signs in with." required>
            <Input type="email" defaultValue={FX.people.userEmail} />
          </Field>
          <Field label="Callback number" error="Enter the number the member asked to be called on.">
            <Input placeholder="555-0100" />
          </Field>
          <Field label="Record ID" hint="Assigned when the draft is first saved.">
            <Input disabled defaultValue={FX.records.evaluationId} className="font-mono" />
          </Field>
        </div>
      </Specimen>

      <Specimen
        name="Input and Textarea"
        description="Textarea starts at 3 lines, grows to 8, then scrolls; the counter appears from 90% of the limit. Type / in the last field to insert a fixture snippet."
      >
        <div className="flex max-w-md flex-col gap-4">
          <Field label="Coaching notes" hint="What was discussed and agreed." required>
            <Textarea minLength={10} maxLength={4000} placeholder="Summarise the coaching conversation." />
          </Field>
          <Field label="Coaching notes, near the limit">
            <Textarea maxLength={4000} defaultValue={longNote} />
          </Field>
          <Field label="Return reason, in error" error="Say what the QAS should change, in at least 10 characters.">
            <Textarea minLength={10} maxLength={4000} />
          </Field>
          <Field label="Coaching notes, disabled" hint="Locked once coaching is accepted.">
            <Textarea disabled defaultValue={FX.text.coachingNote} />
          </Field>
          <Field label="Overall comment, with snippets" hint="Explain the overall score.">
            <Textarea maxLength={4000} slashInsert={GALLERY_SLASH_INSERT} />
          </Field>
        </div>
      </Specimen>

      <Specimen name="DateTimeInput and DateInput" description="A wall-clock value with the zone it is interpreted in; dates for calendar fields.">
        <div className="flex max-w-md flex-col gap-4">
          <Field label="Encounter date and time" required>
            <DateTimeInput timeZone={timeZone} minDate={FX.dates.minEncounterDate} />
          </Field>
          <Field label="Coaching delivered date">
            <DateInput timeZone={timeZone} />
          </Field>
          <Field label="Coaching delivered date, required" required>
            <DateInput timeZone={timeZone} />
          </Field>
          <Field label="Encounter date and time, in error" error="Enter a date and time on or before now.">
            <DateTimeInput timeZone={timeZone} minDate={FX.dates.minEncounterDate} />
          </Field>
          <Field label="Coaching delivered date, in error" error="Enter the date the coaching took place.">
            <DateInput timeZone={timeZone} />
          </Field>
          <Field label="Encounter date and time, disabled" hint="Locked once the evaluation is submitted.">
            <DateTimeInput timeZone={timeZone} minDate={FX.dates.minEncounterDate} disabled />
          </Field>
          <Field label="Coaching delivered date, disabled" hint="Locked once coaching is accepted.">
            <DateInput timeZone={timeZone} disabled />
          </Field>
          <Field label="Activation date and time, bounded" hint="From now to one year ahead, as the proposal forms bound a future activation.">
            <DateTimeInput timeZone={timeZone} {...activationBounds} />
          </Field>
        </div>
      </Specimen>

      <Specimen name="TimeInput" description="A time of day in quarter-hour steps, with the zone of the calendar it belongs to.">
        <div className="flex max-w-md flex-col gap-4">
          <Field label="Business day starts">
            <TimeInput timeZone={timeZone} defaultValue={FX.times.businessStartLocal} />
          </Field>
          <Field label="Business day starts, disabled" hint="Locked while a request for this calendar is pending.">
            <TimeInput timeZone={timeZone} defaultValue={FX.times.businessStartLocal} disabled />
          </Field>
          <Field label="Business day ends, in error" error="Enter an end time after the start time.">
            <TimeInput timeZone={timeZone} defaultValue={FX.times.invalidEndLocal} />
          </Field>
          <Field label="Business day ends, required" required>
            <TimeInput timeZone={timeZone} defaultValue={FX.times.businessEndLocal} />
          </Field>
        </div>
      </Specimen>

      <Specimen name="Select and Combobox" description="Select for short lists; Combobox (cmdk in a Popover) for lists longer than about 12 items.">
        <div className="flex max-w-md flex-col gap-4">
          <Field label="Encounter type">
            <Select placeholder="Choose an encounter type" options={FX.options.encounterTypes} />
          </Field>
          <Field label="Encounter type, required" required>
            <Select placeholder="Choose an encounter type" options={FX.options.encounterTypes} />
          </Field>
          <Field label="Encounter type, in error" error="Choose the encounter type before you submit.">
            <Select placeholder="Choose an encounter type" options={FX.options.encounterTypes} />
          </Field>
          <Field label="Encounter type, disabled" hint="Locked once the evaluation is submitted.">
            <Select disabled defaultValue={FX.options.encounterTypes[1].value} options={FX.options.encounterTypes} />
          </Field>
          <Field label="Care Navigator">
            <Combobox placeholder="Choose a Care Navigator" options={CARE_NAVIGATOR_OPTIONS} />
          </Field>
          <Field label="Care Navigator, required" required>
            <Combobox placeholder="Choose a Care Navigator" options={CARE_NAVIGATOR_OPTIONS} />
          </Field>
          <Field label="Care Navigator, in error" error="Choose the Care Navigator on the call.">
            <Combobox placeholder="Choose a Care Navigator" options={CARE_NAVIGATOR_OPTIONS} />
          </Field>
          <Field label="Care Navigator, disabled" hint="Locked once the evaluation is submitted.">
            <Combobox disabled defaultValue={CARE_NAVIGATOR_OPTIONS[0].value} options={CARE_NAVIGATOR_OPTIONS} />
          </Field>
          <Field label="Care Navigators, multiple" hint="Choosing an option toggles it; each chosen value is a chip with Remove.">
            <Combobox multiple placeholder="Choose Care Navigators" defaultValue={[CARE_NAVIGATOR_OPTIONS[1].value]} options={CARE_NAVIGATOR_OPTIONS} />
          </Field>
        </div>
      </Specimen>

      <Specimen name="RadioGroup and SegmentedControl" description="RadioGroupItem options in a named group; arrow keys move and select.">
        <RadioGroup label="Item outcome" defaultValue={FX.options.outcomes[0].value}>
          {FX.options.outcomes.map((option) => (
            <RadioGroupItem key={option.value} value={option.value} label={option.label} />
          ))}
        </RadioGroup>
        <RadioGroup label="Item outcome, required" required>
          {FX.options.outcomes.map((option) => (
            <RadioGroupItem key={option.value} value={option.value} label={option.label} />
          ))}
        </RadioGroup>
        <RadioGroup label="Item outcome, in error" error="Choose an outcome for this item.">
          {FX.options.outcomes.map((option) => (
            <RadioGroupItem key={option.value} value={option.value} label={option.label} />
          ))}
        </RadioGroup>
        <RadioGroup label="Item outcome, one option disabled" hint="Partially meets is not offered for this item.">
          {FX.options.outcomes.map((option, index) => (
            <RadioGroupItem key={option.value} value={option.value} label={option.label} disabled={index === 1} />
          ))}
        </RadioGroup>
        <RadioGroup label="Item outcome, disabled" hint="Locked once the evaluation is submitted." disabled defaultValue={FX.options.outcomes[0].value}>
          {FX.options.outcomes.map((option) => (
            <RadioGroupItem key={option.value} value={option.value} label={option.label} disabled />
          ))}
        </RadioGroup>
        <SegmentedControl label="View" value={view} onValueChange={setView} options={FX.options.views} />
        <SegmentedControl
          label="View, one option disabled"
          defaultValue={FX.options.views[0].value}
          options={FX.options.views.map((option, index) => (index === 1 ? { ...option, disabled: true } : option))}
        />
      </Specimen>

      <Specimen name="Checkbox and Switch" description="24 px hit area minimum.">
        <div className="flex max-w-md flex-col gap-4">
          <Field label="Include closed evaluations">
            <Checkbox defaultChecked />
          </Field>
          <Field label="Include deleted drafts">
            <Checkbox />
          </Field>
          <Field label="Select every evaluation on this page">
            <Checkbox checked="indeterminate" onCheckedChange={() => {}} />
          </Field>
          <Field label="Include other programs" hint="Your role reads one program.">
            <Checkbox disabled />
          </Field>
          <Field label="Email me when an evaluation is assigned">
            <Switch />
          </Field>
          <Field label="Email me a daily summary">
            <Switch defaultChecked />
          </Field>
          <Field label="Text me when a stage is overdue" hint="Text messages are not offered in the pilot.">
            <Switch disabled />
          </Field>
        </div>
      </Specimen>

      <Specimen name="Tabs" description="TabsList, TabsTrigger and TabsContent.">
        <Tabs defaultValue="summary">
          <TabsList aria-label="Evaluation sections">
            <TabsTrigger value="summary">Summary</TabsTrigger>
            <TabsTrigger value="timeline">Timeline</TabsTrigger>
            <TabsTrigger value="coaching">Coaching</TabsTrigger>
          </TabsList>
          <TabsContent value="summary">
            <p className="text-muted">The evaluation summary.</p>
          </TabsContent>
          <TabsContent value="timeline">
            <p className="text-muted">Every stage, in order.</p>
          </TabsContent>
          <TabsContent value="coaching">
            <p className="text-muted">Coaching notes and verification.</p>
          </TabsContent>
        </Tabs>
      </Specimen>

      <Specimen name="Dialog, ConfirmDialog and Sheet" description="Focus is trapped, Escape closes, focus returns to the trigger. ConfirmDialog names its effect.">
        <Row>
          <DialogSpecimen />
          <ConfirmDialog
            trigger={<Button variant="secondary">Open confirm dialog</Button>}
            title="Delete this draft?"
            description="The draft moves to Recently deleted."
            confirmLabel={label(ACTION_LABELS, FX.labels.action)}
            confirmVariant="danger"
            onConfirm={() => true}
          />
          <SheetSpecimen />
        </Row>
      </Specimen>

      <Specimen name="Popover, DropdownMenu and Tooltip" description="Dismissible with Escape; popovers and tooltips stay while hovered.">
        <Row>
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="secondary">Open popover</Button>
            </PopoverTrigger>
            <PopoverContent aria-label="Filter help">
              <p className="text-body-strong">Filter help</p>
              <p className="text-muted">Filters combine: a row must match every chip.</p>
            </PopoverContent>
          </Popover>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="secondary">Row actions</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuLabel>Evaluation</DropdownMenuLabel>
              <DropdownMenuItem>Open</DropdownMenuItem>
              <DropdownMenuItem>Duplicate</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Sort by</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={sortBy} onValueChange={setSortBy}>
                <DropdownMenuRadioItem value="due">Due date</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="updated">Last updated</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="danger">{label(ACTION_LABELS, FX.labels.action)}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Tooltip content="Opens the evaluation in its own page">
            <Button variant="secondary">Show tooltip</Button>
          </Tooltip>
        </Row>
      </Specimen>

      <Specimen name="Toast (ToastProvider and useToast)" description="Success and info announce politely; failures through an alert and stay until dismissed.">
        <ToastButtons />
      </Specimen>

      <Specimen name="Banner" description="Persistent until resolved; danger is an alert.">
        <div className="flex flex-col gap-3">
          <Banner variant="info" title="Live updates paused for this list">
            The list refreshes when the connection returns.
          </Banner>
          <Banner variant="success" title="Coaching accepted">
            The evaluation is closed.
          </Banner>
          <Banner variant="warning" title="Due soon">
            QA Lead review is due within two business hours.
          </Banner>
          <Banner variant="danger" title="This record could not be saved">
            {FX.text.errorMessage}
          </Banner>
        </div>
      </Specimen>

      <Specimen name="EmptyState" description="All clear, no results, no access, and error.">
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="rounded-lg border border-border">
            <EmptyState
              variant="all-clear"
              description="Nothing is waiting for you."
              nextDeadline={
                <>
                  Next deadline <DateTime iso={nextDeadlineIso} timeZone={timeZone} />
                </>
              }
            />
          </div>
          <div className="rounded-lg border border-border">
            <EmptyState variant="no-results" description="No evaluation matches these filters." onClearFilters={() => {}} />
          </div>
          <div className="rounded-lg border border-border">
            <EmptyState variant="no-access" description="An Administrator can change your access." />
          </div>
          <div className="rounded-lg border border-border">
            <EmptyState
              variant="error"
              error={{ message: FX.text.errorMessage, details: { requestId: FX.text.requestId } }}
              onRetry={() => {}}
            />
          </div>
        </div>
      </Specimen>

      <Specimen name="StaleMarker" description="A list whose background refresh failed keeps its content, with the time it was last loaded and Retry.">
        <StaleMarker status={{ state: 'failed', lastLoadedAtIso: FX.instants.sampleIso }} timeZone={FX.timeZone} onRetry={() => {}} />
      </Specimen>

      <Specimen name="PreservedText" description="Text the user typed for an action that can no longer be sent, with Copy text and Dismiss.">
        <div className="max-w-xl">
          <PreservedTextSpecimen />
        </div>
      </Specimen>

      <Specimen name="DiffCard" description="Before and after columns for each changed field; the unchanged fields collapsed behind one disclosure. Imported from its own file.">
        <div className="max-w-2xl">
          <DiffCard title="Version 1 against version 2" rows={DIFF_ROWS} collapsedLabel="Unchanged fields" />
        </div>
        <div className="max-w-2xl">
          <DiffCard title="With a pinned outcome and a rubric group" rows={DIFF_ROWS} pinned={DIFF_PINNED} groups={DIFF_GROUPS} collapsedLabel="Unchanged fields" />
        </div>
      </Specimen>

      <Specimen name="EntityLink" description="Resolved through the route table with the reader's capabilities; plain text when the reader cannot open the target.">
        <SessionProvider value={ENTITY_SESSION}>
          <ul className="flex flex-col gap-2">
            <li>
              <EntityLink type="evaluation" id={FX.records.evaluationId} label={FX.records.evaluationLabel} className={LINK} />
            </li>
            <li>
              <EntityLink type="recurrence_case" id={FX.records.recurrenceCaseId} label={FX.records.recurrenceCaseLabel} className={LINK} />
            </li>
            <li>
              <EntityLink type="user" id={FX.records.userId} label={FX.records.userLabel} />
              <span className="text-small text-muted"> (plain text: the reader cannot open user records)</span>
            </li>
          </ul>
        </SessionProvider>
      </Specimen>

      <Specimen name="DateTime, Encounter, Score, MrnText and Kbd">
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-[max-content_1fr] sm:gap-x-6">
          <dt className="text-muted">DateTime</dt>
          <dd>
            <DateTime iso={sampleIso} timeZone={timeZone} />
          </dd>
          <dt className="text-muted">DateTime, date</dt>
          <dd>
            <DateTime iso={sampleIso} timeZone={timeZone} variant="date" />
          </dd>
          <dt className="text-muted">DateTime, time</dt>
          <dd>
            <DateTime iso={sampleIso} timeZone={timeZone} variant="time" />
          </dd>
          <dt className="text-muted">DateTime, compact</dt>
          <dd>
            <DateTime iso={sampleIso} timeZone={timeZone} variant="compact" now={nowIso} />
          </dd>
          <dt className="text-muted">DateTime, relative</dt>
          <dd>
            <DateTime iso={sampleIso} timeZone={timeZone} variant="relative" now={nowIso} />
          </dd>
          <dt className="text-muted">DateTime, no value</dt>
          <dd>
            <DateTime iso={null} timeZone={timeZone} />
          </dd>
          <dt className="text-muted">Encounter</dt>
          <dd>
            <Encounter content={FX.encounters.recorded} />
          </dd>
          <dt className="text-muted">Encounter, not recorded</dt>
          <dd>
            <Encounter content={FX.encounters.missing} />
          </dd>
          <dt className="text-muted">Score</dt>
          <dd>
            <Score value={FX.scores.scored} />
          </dd>
          <dt className="text-muted">Score, not scored</dt>
          <dd>
            <Score value={FX.scores.notScored} />
          </dd>
          <dt className="text-muted">MrnText, masked</dt>
          <dd>
            <MrnText view={FX.mrn.masked} />
          </dd>
          <dt className="text-muted">MrnText, hidden</dt>
          <dd>
            <MrnText view={FX.mrn.hidden} />
          </dd>
          <dt className="text-muted">MrnText, full</dt>
          <dd>
            <MrnText view={FX.mrn.full} />
          </dd>
          <dt className="text-muted">Kbd</dt>
          <dd className="flex items-center gap-1">
            <Kbd>Ctrl</Kbd>
            <Kbd>K</Kbd>
          </dd>
        </dl>
      </Specimen>

      <Specimen name="BrandMark and BrandTile" description="The mark below 24 px (favicon geometry), at 24 and 48 px in each tone, and the tile.">
        <Row caption="BrandMark: 16 px, 24 px colour, 24 px mono (inherits the text colour), 48 px colour">
          <BrandMark size={16} label={`${PRODUCT_NAME} mark, 16 px`} />
          <BrandMark size={24} label={`${PRODUCT_NAME} mark, 24 px`} />
          <span className="inline-flex text-brand">
            <BrandMark size={24} tone="mono" label={`${PRODUCT_NAME} mark, mono`} />
          </span>
          <BrandMark size={48} label={`${PRODUCT_NAME} mark, 48 px`} />
        </Row>
        <Row caption="BrandTile: the 24 px mono mark in its 32 px tile">
          <BrandTile label={`${PRODUCT_NAME} tile`} />
        </Row>
      </Specimen>

      <Specimen
        name="ClassificationBadge, SeverityBadge, StatusPill and FlagTag"
        description="Each status marker in its states; the Status encodings section shows every key."
      >
        <Row caption="ClassificationBadge: classified, provisional and not classified">
          <ClassificationBadge classification={CLASSIFICATION_KEYS[0]} />
          <ClassificationBadge classification={CLASSIFICATION_KEYS[0]} provisional />
          <ClassificationBadge classification={null} />
        </Row>
        <Row caption="Under a Critical Failure override: SeverityBadge first, then the neutral ScoreBand">
          <SeverityBadge severity="critical" criticalFailureOverride />
          <ScoreBand classification={CLASSIFICATION_KEYS[0]} />
        </Row>
        <Row caption="SeverityBadge: medium, high, critical with the override, and not classified">
          <SeverityBadge severity="medium" />
          <SeverityBadge severity="high" />
          <SeverityBadge severity="critical" criticalFailureOverride />
          <SeverityBadge severity={null} />
        </Row>
        <Row caption="StatusPill: long and short form">
          <StatusPill status={FX.labels.status} />
          <StatusPill status={FX.labels.status} short />
        </Row>
        <Row caption="FlagTag: Red Flag and Critical Failure">
          <FlagTag {...FX.flags.redFlag} />
          <FlagTag {...FX.flags.criticalFailure} />
        </Row>
      </Specimen>

      <Specimen name="ThresholdBand" description="The classification thresholds with a score marker, and with no score yet.">
        <Row caption="With a score of 76.0%">
          <div className="w-full max-w-md">
            <ThresholdBand bands={GALLERY_BANDS} score={76} />
          </div>
        </Row>
        <Row caption="No score yet">
          <div className="w-full max-w-md">
            <ThresholdBand bands={GALLERY_BANDS} score={null} />
          </div>
        </Row>
      </Specimen>
    </GallerySection>
  );
}

// ---------------------------------------------------------------------------
// Formatting and labels

function formattingRows() {
  const { timeZone } = FX;
  const { sampleIso, nowIso } = FX.instants;
  const { businessDayMinutes, shortMinutes, mediumMinutes, longMinutes } = FX.durations;
  const L = FX.labels;
  const rows = [];
  for (const variant of ['datetime', 'date', 'time', 'compact', 'relative']) {
    rows.push({
      fn: 'formatDateTime',
      variant,
      input: variant === 'relative' || variant === 'compact' ? `${sampleIso}, now ${nowIso}` : sampleIso,
      output: formatDateTime(sampleIso, { timeZone, variant, now: nowIso }),
    });
  }
  rows.push(
    { fn: 'formatLocalDate', variant: 'calendar date', input: FX.dates.localDate, output: formatLocalDate(FX.dates.localDate) },
    {
      fn: 'formatEncounter',
      variant: 'recorded',
      input: `${FX.encounters.recorded.encounterLocal}, ${FX.encounters.recorded.timezone}`,
      // Rendered through the Encounter primitive, which shows
      // formatEncounter's output and mutes "Not recorded".
      output: <Encounter content={FX.encounters.recorded} />,
    },
    { fn: 'formatEncounter', variant: 'no encounter', input: 'encounterLocal absent', output: <Encounter content={FX.encounters.missing} /> },
    { fn: 'formatBusinessDuration', variant: 'minutes', input: `${shortMinutes} minutes`, output: formatBusinessDuration(shortMinutes) },
    { fn: 'formatBusinessDuration', variant: 'hours', input: `${mediumMinutes} minutes`, output: formatBusinessDuration(mediumMinutes) },
    {
      fn: 'formatBusinessDuration',
      variant: 'days',
      input: `${longMinutes} minutes, ${businessDayMinutes}-minute business day`,
      output: formatBusinessDuration(longMinutes, { businessDayMinutes }),
    },
    {
      fn: 'formatBusinessDuration',
      variant: 'with suffix',
      input: `${mediumMinutes} minutes`,
      output: formatBusinessDuration(mediumMinutes, { suffix: true }),
    },
    { fn: 'formatScore', variant: 'scored', input: String(FX.scores.scored), output: formatScore(FX.scores.scored) },
    { fn: 'formatScore', variant: 'not scored', input: 'null', output: formatScore(FX.scores.notScored) },
    { fn: 'formatMrn', variant: 'masked', input: 'mrnMasked, last four visible', output: formatMrn(FX.mrn.masked) },
    { fn: 'formatMrn', variant: 'hidden', input: 'mrnMasked, nothing visible', output: formatMrn(FX.mrn.hidden) },
    { fn: 'formatMrn', variant: 'full', input: 'mrn sent by the server', output: formatMrn(FX.mrn.full) },
    { fn: 'label', variant: 'status, long', input: `STATUS_LABELS, ${L.status}`, output: label(STATUS_LABELS, L.status) },
    {
      fn: 'label',
      variant: 'status, short',
      input: `STATUS_LABELS, ${L.status}`,
      output: label(STATUS_LABELS, L.status, { short: true }),
    },
    { fn: 'label', variant: 'stage', input: `STAGE_LABELS, ${L.stage}`, output: label(STAGE_LABELS, L.stage) },
    { fn: 'label', variant: 'outcome', input: `OUTCOME_LABELS, ${L.outcome}`, output: label(OUTCOME_LABELS, L.outcome) },
    { fn: 'label', variant: 'live state', input: `LIVE_STATE_LABELS, ${L.liveState}`, output: label(LIVE_STATE_LABELS, L.liveState) },
    { fn: 'label', variant: 'action', input: `ACTION_LABELS, ${L.action}`, output: label(ACTION_LABELS, L.action) },
    {
      fn: 'label',
      variant: `action, role ${L.opsLeadRole}`,
      input: `ACTION_LABELS, ${L.roleAwareAction}, ${label(ROLE_LABELS, L.opsLeadRole)}`,
      output: label(ACTION_LABELS, L.roleAwareAction, { role: L.opsLeadRole }),
    },
    {
      fn: 'label',
      variant: `action, role ${L.otherRole}`,
      input: `ACTION_LABELS, ${L.roleAwareAction}, ${label(ROLE_LABELS, L.otherRole)}`,
      output: label(ACTION_LABELS, L.roleAwareAction, { role: L.otherRole }),
    },
    { fn: 'label', variant: 'role', input: `ROLE_LABELS, ${L.opsLeadRole}`, output: label(ROLE_LABELS, L.opsLeadRole) },
  );
  return rows;
}

/**
 * Fixed inputs and their outputs for every format.js function and variant,
 * and for label(), including the role-aware logAction entry.
 * @spec UI-DS-DEV-010, UI-DS-DEV-012
 */
function FormattingSection() {
  const rows = formattingRows();
  return (
    <GallerySection
      id="gallery-formatting"
      title="Formatting and labels"
      description={`Every instant is shown in ${FX.timeZone}. Outputs are computed live by format.js and labels.js.`}
    >
      <Table caption="Formatting and label examples" columns={['Function', 'Variant', 'Input', 'Output']}>
        {rows.map((row) => (
          // Each cell's text is padded with spaces so the row reads as
          // separate words when its text is taken as a whole.
          <tr key={`${row.fn} ${row.variant}`}>
            <td className={TD}>
              {' '}
              <code className="font-mono">{row.fn}</code>{' '}
            </td>
            <td className={TD}> {row.variant} </td>
            <td className={TD}>
              {' '}
              <code className="font-mono break-all text-muted">{row.input}</code>{' '}
            </td>
            <td className={TD}>{row.output}</td>
          </tr>
        ))}
      </Table>
    </GallerySection>
  );
}

// ---------------------------------------------------------------------------
// Charts (fixture series only: test data, no request)

const CHART_WEEKS = Object.freeze(['2026-08-10', '2026-08-17', '2026-08-24', '2026-08-31', '2026-09-07', '2026-09-14', '2026-09-21', '2026-09-28']);
const SCORE_SERIES = Object.freeze([84.5, 83.9, 82.7, 81.0, 83.2, 82.0, 81.6, 82.4]);
const PANEL_SERIES = Object.freeze([
  { key: 'P1', label: 'Program One', values: [82, 84, 83, 86, 85, 87] },
  { key: 'P2', label: 'Program Two', values: [76, 74, 78, 77, 79, 80] },
  { key: 'P3', label: 'Program Three', values: [88, 86, 87, 85, 84, 86] },
  { key: 'P4', label: 'Program Four', values: [70, 73, 72, 75, 74, 77] },
  { key: 'P5', label: 'Program Five', values: [91, 90, 92, 89, 90, 91] },
]);
const BREACH_REASONS = Object.freeze([
  { reason: 'Staffing', count: 5 },
  { reason: 'System issue', count: 3 },
  { reason: 'Training day', count: 1 },
]);
const CHART_AS_OF = FX.instants.sampleIso;
const CHART_EPOCH = '01JA4M3Z8KEPOCH00000000000';
const LINE_MARGIN = { top: 8, right: 112, bottom: 4, left: 0 };

/** The quiet axes and grid every gallery chart shares (Chart chrome). */
function quietAxes({ yDomain, xKey = 'week', shortDates = false }) {
  return [
    <CartesianGrid key="grid" vertical={false} stroke="var(--viz-grid)" strokeWidth={1} />,
    <XAxis key="x" dataKey={xKey} axisLine={false} tickLine={false} minTickGap={12} tickFormatter={shortDates ? (week) => week.slice(5) : undefined} />,
    <YAxis key="y" domain={yDomain} axisLine={false} tickLine={false} width={36} />,
    <ReferenceLine key="zero" y={0} stroke="var(--border-control)" strokeWidth={1} />,
  ];
}

function scoreTable(rows) {
  return {
    caption: 'Average score by week',
    columns: [
      { key: 'week', label: 'Week of' },
      { key: 'score', label: 'Average score' },
    ],
    rows: rows.map((r) => ({ key: r.week, week: r.week, score: r.score.toFixed(1) })),
  };
}

function ScoreLineChart({ data, label }) {
  const last = data.length - 1;
  return (
    <ChartArea height={220}>
      <LineChart data={data} margin={LINE_MARGIN}>
        {quietAxes({ yDomain: [0, 100] })}
        <Line
          dataKey="score"
          stroke="var(--viz-cat-1)"
          strokeWidth={2}
          dot={false}
          isAnimationActive={false}
          label={(p) => (p.index === last ? <LineEndLabel key="end" x={p.x + 4} series={[{ key: 'score', label, ys: [p.y] }]} /> : null)}
        />
      </LineChart>
    </ChartArea>
  );
}

function galleryMetric(key, unit, value, display, fp) {
  return {
    key,
    params: {},
    unit,
    value,
    display,
    smallSample: false,
    asOfIso: CHART_AS_OF,
    drill: { key, params: {}, parts: ['population'], fingerprints: { population: fp } },
  };
}

const galleryDrill = (metric) => ({ key: metric.key, params: {}, part: 'population', preset: 'last_30_days', asOfIso: CHART_AS_OF, storeEpoch: CHART_EPOCH, fp: metric.drill.fingerprints.population });

/**
 * ChartFrame with a headline, with the fallback name, below its minimum and
 * as five small multiples, each frame at headingLevel 3 under its specimen
 * heading; Sparkline, BulletGraph and MetricCard specimens.
 * @spec UI-DS-DEV-015
 */
function ChartsSection() {
  const scoreRows = CHART_WEEKS.map((week, i) => ({ week, score: SCORE_SERIES[i] }));
  const panelRows = PANEL_SERIES[0].values.map((_, i) => ({ week: CHART_WEEKS[i], ...Object.fromEntries(PANEL_SERIES.map((s) => [s.key, s.values[i]])) }));
  const sparkPoints = CHART_WEEKS.map((week, i) => ({ key: week, value: [80.1, 81.2, null, 79.5, 82, 83.4, 82.9, 84][i], smallSample: i === 3 }));
  const meets = galleryMetric('quality.meets_rate', 'rate', 71.4, '71.4% (35 of 49)', '0123456789abcdef');
  const avg = galleryMetric('quality.avg_score', 'score', 82.4, '82.4 (n = 49)', 'fedcba9876543210');

  return (
    <GallerySection
      id="gallery-charts"
      title="Charts"
      description="ChartFrame around Recharts, and the custom SVG Sparkline and BulletGraph, from fixture series. No legend: series are labelled at the mark."
    >
      <Group title="ChartFrame">
        <div className="grid gap-4 lg:grid-cols-2">
          <ChartFrame
            headingLevel={3}
            name="Score trend"
            headline="Average score 82.4, down 2.1 from the previous 4 weeks"
            subtitle="Average score by week, by encounter date, 2026-08-10 to 2026-10-04, n = 148"
            series={[{ key: 'score', label: 'Average score' }]}
            yDomain={[0, 100]}
            renderChart={() => <ScoreLineChart data={scoreRows} label="Average score" />}
            table={scoreTable(scoreRows)}
            pointCount={scoreRows.length}
            minPoints={3}
            emptyText="Not enough data for a trend: 2 points in this period"
          />
          <ChartFrame
            headingLevel={3}
            name="Breach reasons"
            headline={null}
            subtitle="SLA breaches by category, by attempt date, 2026-09-06 to 2026-10-05, n = 9"
            series={[{ key: 'count', label: 'Breaches' }]}
            renderChart={() => (
              <ChartArea height={180}>
                <BarChart data={BREACH_REASONS} layout="vertical" margin={{ top: 4, right: 40, bottom: 4, left: 8 }}>
                  <CartesianGrid vertical={false} stroke="var(--viz-grid)" strokeWidth={1} />
                  <XAxis type="number" domain={[0, 'dataMax']} axisLine={false} tickLine={false} allowDecimals={false} />
                  <YAxis type="category" dataKey="reason" axisLine={false} tickLine={false} width={96} />
                  <ReferenceLine x={0} stroke="var(--border-control)" strokeWidth={1} />
                  <Bar dataKey="count" fill="var(--viz-cat-2)" isAnimationActive={false} barSize={16}>
                    <LabelList dataKey="count" content={(p) => <BarValueLabel {...p} layout="vertical" />} />
                  </Bar>
                </BarChart>
              </ChartArea>
            )}
            table={{
              caption: 'Breaches by category',
              columns: [
                { key: 'reason', label: 'Category' },
                { key: 'count', label: 'Breaches' },
              ],
              rows: BREACH_REASONS.map((r) => ({ key: r.reason, reason: r.reason, count: String(r.count) })),
            }}
            pointCount={BREACH_REASONS.length}
            minPoints={1}
            emptyText="No breaches in this period"
          />
          <ChartFrame
            headingLevel={3}
            name="Classification mix"
            headline={null}
            subtitle="Share of counted evaluations by classification, by week, 2026-09-28 to 2026-10-04, n = 2"
            series={[{ key: 'share', label: 'Share' }]}
            renderChart={() => null}
            table={null}
            pointCount={2}
            minPoints={3}
            emptyText="Not enough data for a trend: 2 points in this period"
          />
        </div>
        <ChartFrame
          headingLevel={3}
          name="Average score by program"
          headline="Program Five holds the highest average score in all six weeks"
          subtitle="Average score by week and program, by encounter date, 2026-08-10 to 2026-09-20, n = 412"
          series={PANEL_SERIES.map(({ key, label }) => ({ key, label }))}
          yDomain={[0, 100]}
          renderChart={({ series, yDomain }) => (
            <ChartArea height={160}>
              <LineChart data={panelRows} margin={{ top: 8, right: 20, bottom: 4, left: 0 }}>
                {quietAxes({ yDomain, shortDates: true })}
                <Line dataKey={series[0].key} stroke="var(--viz-cat-1)" strokeWidth={2} dot={false} isAnimationActive={false} />
              </LineChart>
            </ChartArea>
          )}
          table={{
            caption: 'Average score by week and program',
            columns: [{ key: 'week', label: 'Week of' }, ...PANEL_SERIES.map(({ key, label }) => ({ key, label }))],
            rows: panelRows.map((r) => ({ ...Object.fromEntries(PANEL_SERIES.map((s) => [s.key, String(r[s.key])])), key: r.week, week: r.week })),
          }}
          pointCount={panelRows.length}
          minPoints={3}
          emptyText="Not enough data for a trend"
        />
      </Group>
      <Group title="Sparkline" description="A gap (no data in week 3), a small-sample point (hollow) and a marker (hover it).">
        <Row>
          <Sparkline
            points={sparkPoints}
            markers={[{ key: CHART_WEEKS[5], label: 'Coaching accepted 2026-09-14' }]}
            label="Average score, 8 weeks to the week of 2026-09-28: 80.1 to 84.0, no data in week 3, coaching accepted 2026-09-14"
            domain={[70, 90]}
            className="h-12 w-48"
          />
          <Sparkline points={CHART_WEEKS.map((week) => ({ key: week, value: null, smallSample: false }))} label="Average score: no data" />
        </Row>
      </Group>
      <Group title="BulletGraph" description="With a comparison tick, with a suppressed tick and its reason, and with no value.">
        <div className="grid gap-6 sm:grid-cols-3">
          <BulletGraph
            value={82.4}
            display="82.4 (n = 49)"
            ranges={[
              { from: 0, to: 60, label: 'Critical' },
              { from: 60, to: 75, label: 'High' },
              { from: 75, to: 85, label: 'Medium' },
              { from: 85, to: 100, label: 'Meets Standard and above for this program' },
            ]}
            tick={{ value: 84.5, label: 'Previous period 84.5' }}
          />
          <BulletGraph
            value={71.4}
            display="71.4% (35 of 49)"
            ranges={[{ from: 0, to: 100, label: null }]}
            tick={null}
            tickSuppressedReason="No comparison: the previous period is a small sample"
          />
          <BulletGraph value={null} display="No data" ranges={[{ from: 0, to: 100, label: null }]} tick={null} />
        </div>
      </Group>
      <Group title="MetricCard" description="Neutral cards linking to the drill route; never both a sparkline and a bullet graph.">
        <div className="grid gap-4 sm:grid-cols-2">
          <MetricCard
            name="Average score"
            metric={avg}
            drillTarget={galleryDrill(avg)}
            delta="Down 2.1 from the previous 30 days"
            sparkline={{ points: sparkPoints, markers: [], label: 'Average score, 8 weeks: 80.1 to 84.0', domain: [70, 90] }}
          />
          <MetricCard
            name="Meets Standard"
            metric={meets}
            drillTarget={galleryDrill(meets)}
            bullet={{ value: 71.4, display: '71.4% (35 of 49)', ranges: [{ from: 0, to: 100, label: null }], tick: { value: 70, label: 'Previous period 70.0%' } }}
          />
        </div>
      </Group>
    </GallerySection>
  );
}

// ---------------------------------------------------------------------------
// Page

function SectionIndex() {
  return (
    <nav aria-label="Gallery sections">
      <ul className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {SECTIONS.map((section) => (
          <li key={section.id}>
            <Button
              variant="link"
              size={32}
              onClick={() => document.getElementById(section.id)?.scrollIntoView({ block: 'start' })}
            >
              {section.title}
            </Button>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/**
 * The design-system gallery page. `query` holds the decoded parameters of
 * the #/dev/gallery hash: `theme=light` (the default) or `theme=dark` sets
 * data-theme on <html> through applyTheme whatever the dark-theme gate, and
 * is never stored.
 * @spec UI-DS-DEV-001, UI-DS-DEV-003, UI-DS-DEV-004, UI-DS-DEV-011, UI-DS-DEV-012, UI-DS-DEV-013
 */
export function DesignGallery({ query = {} }) {
  const theme = galleryTheme(query);

  useLayoutEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useLayoutEffect(() => {
    document.title = `${GALLERY_TITLE} · ${PRODUCT_NAME}`;
  }, []);

  const shellPreviewLink = (
    <Link to={`${SHELL_PREVIEW_PATH}${buildQuery({ theme: query.theme })}`} className={LINK}>
      Open the shell preview
    </Link>
  );

  return (
    <TooltipProvider>
      <ToastProvider>
        <div className="min-h-screen bg-bg text-text">
          <SkipLink />
          <main id="main-content" tabIndex={-1} className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 outline-none lg:px-6">
            <PageHeader
              title={GALLERY_TITLE}
              description={`The ${PRODUCT_NAME} design system as built, in the ${theme} theme. Development only.`}
              actions={shellPreviewLink}
            />
            <SectionIndex />
            <div className="flex flex-col gap-6">
              <TokensSection theme={theme} />
              <TypographySection />
              <BrandSection />
              <StatusSection />
              <PrimitivesSection />
              <ChartsSection />
              <FormattingSection />
            </div>
          </main>
        </div>
      </ToastProvider>
    </TooltipProvider>
  );
}
