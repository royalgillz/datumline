// Every declared foreground and background token pair, listed once, with its
// theme and kind: `text` (4.5:1, WCAG 1.4.3 without the large-text
// allowance), `non-text` (3:1, WCAG 1.4.11) or `exempt` (the decorative
// --border divider and the --text-disabled disabled-control pairs).
// Pairs name tokens only; every value comes from tokens.css. The token
// contrast test and the design-system gallery both read this list.
// --accent renders only in the colour mark, which is drawn only on --surface
// (never directly on the light --bg, where it stays below 3:1), so --accent
// on --surface is declared in both themes. --text-muted is the token of
// every placeholder-like text, declared on the --surface control fill and
// the --bg read-only fill.
// @spec UI-DS-TOKEN-040, UI-DS-TOKEN-054, UI-DS-TOKEN-034, UI-DS-TOKEN-035, UI-DS-TOKEN-036, UI-DS-TOKEN-038, UI-DS-TOKEN-049, UI-DS-TOKEN-050, UI-DS-TOKEN-051, UI-DS-TOKEN-052, UI-DS-TOKEN-053, UI-DS-VIZ-005, UI-DS-VIZ-006, UI-DS-PRIM-024, UI-DS-CHART-033

const THEMES = ['light', 'dark'];
const STATUSES = ['success', 'warning', 'high', 'danger', 'info'];
const VIZ = ['--viz-meets', '--viz-medium', '--viz-high', '--viz-critical'];
const VIZ_CATEGORICAL = ['--viz-cat-1', '--viz-cat-2', '--viz-cat-3', '--viz-cat-4'];
const BANDS = ['--band-critical', '--band-high', '--band-medium', '--band-meets'];

const text = (fg, bg) => ({ fg, bg, kind: 'text' });
const nonText = (fg, bg) => ({ fg, bg, kind: 'non-text' });
const exempt = (fg, bg) => ({ fg, bg, kind: 'exempt' });

function pairsFor(theme) {
  const pairs = [
    // Body text, metadata and every placeholder-like text
    text('--text', '--surface'),
    text('--text', '--bg'),
    text('--text-muted', '--surface'),
    text('--text-muted', '--bg'),
    // Links, active navigation, selected rows
    text('--brand', '--surface'),
    text('--brand', '--bg'),
    text('--brand', '--brand-subtle'),
    text('--text', '--brand-subtle'),
    text('--text-muted', '--brand-subtle'),
    // Tooltips: --surface ink on a --text fill
    text('--surface', '--text'),
    // Primary and destructive buttons
    text('--on-brand', '--brand'),
    text('--on-danger', '--status-danger-fg'),
    // Workflow status pills
    text('--neutral-pill-fg', '--neutral-pill-bg'),
    // Status badges, banners and status text
    ...STATUSES.flatMap((s) => [
      text(`--status-${s}-fg`, `--status-${s}-bg`),
      text(`--status-${s}-fg`, '--surface'),
      text(`--status-${s}-fg`, '--bg'),
      text('--text', `--status-${s}-bg`),
    ]),
    // Control boundaries, focus indicator and graphics
    nonText('--border-control', '--surface'),
    nonText('--border-control', '--bg'),
    nonText('--focus-ring', '--surface'),
    nonText('--focus-ring', '--bg'),
    // The colour mark's ground line, drawn only on --surface
    nonText('--accent', '--surface'),
    // Raised layers (e2 and e3: popovers, menus, select and combobox lists,
    // toasts, dialogs and sheets) paint --surface-raised
    text('--text', '--surface-raised'),
    text('--text-muted', '--surface-raised'),
    text('--brand', '--surface-raised'),
    ...STATUSES.map((s) => text(`--status-${s}-fg`, '--surface-raised')),
    nonText('--border-control', '--surface-raised'),
    nonText('--focus-ring', '--surface-raised'),
    // Classification chart fills on the chart surface
    ...VIZ.map((v) => nonText(v, '--surface')),
    // Categorical series fills (programs, Care Navigators) on the chart surface
    ...VIZ_CATEGORICAL.map((v) => nonText(v, '--surface')),
    // Threshold band fills and the small-sample marker on the chart surface
    ...BANDS.map((v) => nonText(v, '--surface')),
    nonText('--viz-small-n', '--surface'),
    // A value written inside a chart segment: --surface ink on the segment fills that carry one (UI-DS-TOKEN-054)
    text('--surface', '--viz-cat-1'),
    text('--surface', '--status-danger-fg'),
    text('--surface', '--status-warning-fg'),
    // Chart chrome: the bullet-graph measure and tick, and the SlaChip
    // allowance meter track with its live-state fills and Due Soon tick
    nonText('--text', '--viz-grid'),
    nonText('--text', '--viz-band'),
    // The bullet-graph measure on its graded ground
    nonText('--viz-cat-1', '--viz-grid'),
    nonText('--viz-cat-1', '--viz-band'),
    nonText('--text-muted', '--viz-grid'),
    nonText('--status-warning-fg', '--viz-grid'),
    nonText('--status-danger-fg', '--viz-grid'),
    // Exempt: decorative divider and disabled controls
    exempt('--border', '--surface'),
    exempt('--border', '--bg'),
    exempt('--text-disabled', '--surface'),
    exempt('--text-disabled', '--bg'),
    exempt('--border', '--surface-raised'),
    exempt('--text-disabled', '--surface-raised'),
    exempt('--viz-grid', '--surface'),
    exempt('--viz-band', '--surface'),
  ];
  if (theme === 'light') {
    // The warning badge fill carries --text as its ink, and the light
    // primary button is white (--surface) on --brand.
    pairs.push(text('--text', '--status-warning-fill'));
    pairs.push(text('--surface', '--brand'));
  } else {
    // Dark primary buttons: --brand fill with --bg text.
    pairs.push(text('--bg', '--brand'));
    // The dark --accent also clears 3:1 on the dark --bg.
    pairs.push(nonText('--accent', '--bg'));
  }
  return pairs.map((p) => ({ ...p, theme }));
}

export const TOKEN_PAIRS = Object.freeze(THEMES.flatMap(pairsFor).map((p) => Object.freeze(p)));
