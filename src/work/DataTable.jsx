// DataTable: the shared table of every evaluation list (work-queues design,
// `DataTable` contract; Loading, Empty, Error, and Stale States).
//
//   <DataTable
//     label            the table's accessible name
//     columns          [{ key, header, sortKey?, cell(row) }]; a sortKey makes the header a sort button
//     rows, rowKey(row)
//     sort             'score', '-updatedAtIso' or null; onSortChange(nextSort)
//     renderCard(row)  the card below 768 px
//     loading          a first load is pending (skeleton rows)
//     error, onRetry   a load failure with no rows: { message, requestId }
//     stale, timeZone  the query status of a failed background refresh (StaleMarker)
//     empty            what to show when the list has no rows
//     paging           { first, last, total, hasPrevious, hasNext, onPrevious, onNext, limit, onLimitChange }
//     selection        Map of rowKey(row) to the version seen; absent for no selection column
//     onSelectionChange(next)  the whole next Map (a row selected here maps to row.version)
//     toolbar          controls at the right end of the row above the table (Export CSV)
//   />
//
//   <DensityProvider>  a page's one density choice; <DensityControl /> renders it in the page's
//                      filter row or page header, and every DataTable inside reads it. A DataTable
//                      outside a provider is its own page and renders its own control.
//   <TableCard primary meta menu />  the one narrow card: primary line, one meta line joined
//                      with " · ", the row menu at the top right.
//   A column keyed `actions` is the row-actions column: last, fixed width, at the right edge.
//
// The rows are shown exactly as given: sorting, filtering and paging are the
// server's.
import { createContext, Fragment, useContext, useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';

import { Button } from '../ui/Button.jsx';
import { Checkbox } from '../ui/Checkbox.jsx';
import { cn } from '../ui/cn.js';
import { EmptyState } from '../ui/EmptyState.jsx';
import { Field } from '../ui/Field.jsx';
import { SegmentedControl } from '../ui/RadioGroup.jsx';
import { Select } from '../ui/Select.jsx';
import { Skeleton } from '../ui/Skeleton.jsx';
import { StaleMarker } from '../ui/StaleMarker.jsx';
import { readStored, writeStored } from '../ui/storage.js';

const DENSITY_KEY = 'groundline:table-density';
const DENSITIES = Object.freeze([
  { value: 'comfortable', label: 'Comfortable' },
  { value: 'compact', label: 'Compact' },
]);
const PAGE_SIZES = Object.freeze(['25', '50', '100']);
const CARDS_BELOW_PX = 768;
const SKELETON_ROWS = 5;

function viewportWidth() {
  return typeof window === 'undefined' ? 1280 : window.innerWidth;
}

/** The viewport width, following resizes. */
export function useViewportWidth() {
  const [width, setWidth] = useState(viewportWidth);
  useEffect(() => {
    const onResize = () => setWidth(viewportWidth());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return width;
}

function readDensity() {
  return readStored(DENSITY_KEY) === 'compact' ? 'compact' : 'comfortable';
}

/** The density remembered per browser: [density, choose(next)]. */
function useStoredDensity() {
  const [density, setDensity] = useState(readDensity);
  const choose = (value) => {
    setDensity(value);
    writeStored(DENSITY_KEY, value);
  };
  return [density, choose];
}

const DensityContext = createContext(null);

/**
 * One density choice for every DataTable on a page.
 * @spec UI-WORK-TABLE-045, UI-WORK-TABLE-022
 */
export function DensityProvider({ children }) {
  const [density, choose] = useStoredDensity();
  return <DensityContext.Provider value={{ density, choose }}>{children}</DensityContext.Provider>;
}

function DensitySwitch({ density, choose, className }) {
  return <SegmentedControl label="Density" labelHidden value={density} onValueChange={choose} options={DENSITIES} className={className} />;
}

/** The page's one density control; nothing below 768 px, where tables are cards. */
// @spec UI-WORK-TABLE-045
export function DensityControl({ className }) {
  const page = useContext(DensityContext);
  const width = useViewportWidth();
  if (!page || width < CARDS_BELOW_PX) return null;
  return <DensitySwitch density={page.density} choose={page.choose} className={className} />;
}

/**
 * The one narrow card of every DataTable: the primary line, then one meta line
 * joining the other values with " · ", the row menu at the top right.
 * @spec UI-WORK-TABLE-047
 */
export function TableCard({ primary, meta = [], menu = null }) {
  const parts = meta.filter((part) => part !== null && part !== undefined && part !== false && part !== '');
  return (
    <div data-slot="table-card" className="flex flex-col gap-1">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 font-medium">{primary}</div>
        {menu ? <div className="-my-1 shrink-0">{menu}</div> : null}
      </div>
      {parts.length > 0 ? (
        <div data-slot="table-card-meta" className="flex flex-wrap items-center gap-1 text-muted">
          {parts.map((part, i) => (
            <Fragment key={i}>
              {i > 0 ? <span aria-hidden="true">·</span> : null}
              {part}
            </Fragment>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const ACTIONS_KEY = 'actions';
/** The row-actions column: fixed width at the right edge, sized for a 32 px menu button. */
const ACTIONS_CELL = 'w-12 text-right';

function ariaSort(sort, sortKey) {
  if (!sort || sort.replace(/^-/, '') !== sortKey) return 'none';
  return sort.startsWith('-') ? 'descending' : 'ascending';
}

function HeaderCell({ column, sort, onSortChange, padX = 'px-3' }) {
  const className = cn(`sticky top-16 z-10 bg-surface ${padX} py-2 text-left align-bottom text-overline text-muted uppercase`, column.key === ACTIONS_KEY && ACTIONS_CELL);
  if (!column.sortKey) {
    return (
      <th scope="col" className={className}>
        {/* The 32 px box of a sort button, so plain and sortable header text share one line. */}
        <span className="inline-flex min-h-8 items-center">{column.header}</span>
      </th>
    );
  }
  const current = ariaSort(sort, column.sortKey);
  // A click on the current ascending sort reverses it; any other click sorts ascending.
  const next = current === 'ascending' ? `-${column.sortKey}` : column.sortKey;
  const Icon = current === 'ascending' ? ArrowUp : current === 'descending' ? ArrowDown : ArrowUpDown;
  return (
    <th scope="col" aria-sort={current} className={className}>
      <Button variant="ghost" size={32} onClick={() => onSortChange?.(next)} className="gap-1 rounded-sm px-0 text-overline font-semibold text-muted hover:bg-transparent uppercase hover:text-text">
        {column.header}
        <Icon aria-hidden="true" focusable="false" className="size-3.5 shrink-0" />
      </Button>
    </th>
  );
}

/** A checkbox named `name` (the Field label is visually hidden; the 24 px root is the hit area). */
function SelectBox({ name, checked, onCheckedChange, visibleLabel = false }) {
  return (
    <Field label={<span className={visibleLabel ? undefined : 'sr-only'}>{name}</span>} className={visibleLabel ? 'items-center' : 'gap-0'}>
      <Checkbox aria-label={name} checked={checked} onCheckedChange={onCheckedChange} />
    </Field>
  );
}

/** The page checkbox: selects the shown rows, or clears them when all are selected; rows on other pages stay. */
function pageSelectProps(rows, rowKey, selection, onSelectionChange) {
  const shown = rows.filter((row) => selection.has(rowKey(row))).length;
  const all = rows.length > 0 && shown === rows.length;
  return {
    name: 'Select all rows on this page',
    checked: all ? true : shown > 0 ? 'indeterminate' : false,
    onCheckedChange: () => {
      const next = new Map(selection);
      for (const row of rows) {
        if (all) next.delete(rowKey(row));
        else if (!next.has(rowKey(row))) next.set(rowKey(row), row.version);
      }
      onSelectionChange?.(next);
    },
  };
}

function rowSelectProps(row, rowKey, selection, onSelectionChange) {
  const key = rowKey(row);
  return {
    name: `Select ${key}`,
    checked: selection.has(key),
    onCheckedChange: () => {
      const next = new Map(selection);
      if (next.has(key)) next.delete(key);
      else next.set(key, row.version);
      onSelectionChange?.(next);
    },
  };
}

function Footer({ paging }) {
  const { first, last, total, hasPrevious, hasNext, onPrevious, onNext, limit, onLimitChange } = paging;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-3 py-2 text-sm">
      {total != null ? (
        <p className="tabular-nums text-muted">
          Rows {first} to {last} of {total}
        </p>
      ) : (
        <span />
      )}
      <div className="flex flex-wrap items-center gap-3">
        {onLimitChange ? (
          <Field label="Rows per page" className="flex-row items-center gap-2">
            <Select value={String(limit)} onValueChange={onLimitChange} options={PAGE_SIZES.map((size) => ({ value: size, label: size }))} className="w-20" />
          </Field>
        ) : null}
        <Button variant="secondary" size={32} disabled={!hasPrevious} onClick={onPrevious}>
          Previous
        </Button>
        <Button variant="secondary" size={32} disabled={!hasNext} onClick={onNext}>
          Next
        </Button>
      </div>
    </div>
  );
}

/**
 * @spec UI-WORK-TABLE-023, UI-WORK-TABLE-041, UI-WORK-TABLE-045, UI-WORK-TABLE-046, UI-WORK-EXPORT-001, RPT-LIST-033, RPT-LIST-044
 * @spec UI-WORK-TABLE-001, UI-WORK-TABLE-010, UI-WORK-TABLE-011, UI-WORK-TABLE-012, UI-WORK-TABLE-013, UI-WORK-TABLE-017, UI-WORK-TABLE-018, UI-WORK-TABLE-020, UI-WORK-TABLE-021, UI-WORK-TABLE-022, UI-WORK-TABLE-024
 * @spec UI-WORK-STATE-015, UI-WORK-STATE-018, UI-WORK-STATE-019, UI-DS-A11Y-003, UI-DS-A11Y-004
 */
export function DataTable({ label, columns, rows = [], rowKey, sort = null, onSortChange, renderCard, loading = false, error = null, onRetry, stale = null, timeZone, empty = null, paging = null, selection, onSelectionChange, toolbar = null }) {
  const width = useViewportWidth();
  const page = useContext(DensityContext);
  const [ownDensity, chooseOwn] = useStoredDensity();
  const density = page?.density ?? ownDensity;
  const cards = width < CARDS_BELOW_PX && Boolean(renderCard);
  const hasRows = rows.length > 0;
  const selectable = selection instanceof Map;
  // The row-actions column is always the last one.
  const shown = [...columns.filter((c) => c.key !== ACTIONS_KEY), ...columns.filter((c) => c.key === ACTIONS_KEY)];
  // The selection column fits beside the fixed columns at 1024 px only with 8 px cell padding.
  const padX = selectable ? 'px-2' : 'px-3';
  const selectHeader = selectable ? (
    <th scope="col" className={`sticky top-16 z-10 w-10 bg-surface ${padX} py-2 text-left align-bottom`}>
      {hasRows ? <SelectBox {...pageSelectProps(rows, rowKey, selection, onSelectionChange)} /> : null}
    </th>
  ) : null;

  let body;
  if (!hasRows && error) {
    body = <EmptyState variant="error" error={{ message: error.message, details: { requestId: error.requestId ?? undefined } }} onRetry={onRetry} />;
  } else if (!hasRows && loading) {
    body = cards ? (
      <ul aria-label={label} className="flex flex-col gap-2">
        {Array.from({ length: SKELETON_ROWS }, (_, i) => (
          <li key={i} className="rounded-lg border border-border bg-surface p-3">
            {loading ? <Skeleton className="h-12" /> : null}
          </li>
        ))}
      </ul>
    ) : (
      <table aria-label={label} aria-busy="true" data-density={density} className="w-full border-collapse text-sm">
        <thead>
          <tr>
            {selectHeader}
            {shown.map((column) => (
              <th key={column.key} scope="col" className={`sticky top-16 z-10 bg-surface ${padX} py-2 text-left text-overline text-muted uppercase`}>
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: SKELETON_ROWS }, (_, i) => (
            <tr key={i} className="border-t border-border">
              {selectable ? <td className={`${padX} py-3`} /> : null}
              {shown.map((column) => (
                <td key={column.key} className={`${padX} py-3`}>
                  {loading ? <Skeleton /> : null}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  } else if (!hasRows) {
    body = empty;
  } else if (cards) {
    body = (
      <ul aria-label={label} className="flex flex-col gap-2">
        {rows.map((row) => (
          <li key={rowKey(row)} className={cn('rounded-lg border border-border bg-surface p-3 text-sm', selectable && 'flex items-start gap-2')}>
            {selectable ? <SelectBox {...rowSelectProps(row, rowKey, selection, onSelectionChange)} /> : null}
            {selectable ? <div className="min-w-0 flex-1">{renderCard(row)}</div> : renderCard(row)}
          </li>
        ))}
      </ul>
    );
  } else {
    const cellPadding = `${padX} ${density === 'compact' ? 'py-1' : 'py-3'}`;
    body = (
      <table aria-label={label} data-density={density} className="w-full border-collapse text-sm">
        <thead>
          <tr>
            {selectHeader}
            {shown.map((column) => (
              <HeaderCell key={column.key} column={column} sort={sort} onSortChange={onSortChange} padX={padX} />
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)} className="border-t border-border align-middle">
              {selectable ? (
                <td className={cellPadding}>
                  <SelectBox {...rowSelectProps(row, rowKey, selection, onSelectionChange)} />
                </td>
              ) : null}
              {shown.map((column) => (
                <td key={column.key} className={cn(cellPadding, column.key === ACTIONS_KEY && ACTIONS_CELL)}>
                  {column.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  return (
    <div data-slot="data-table" className="flex flex-col gap-2">
      {stale || toolbar || (hasRows && ((!cards && !page) || (cards && selectable))) ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <StaleMarker status={stale} timeZone={timeZone} onRetry={onRetry} />
          {cards && selectable && hasRows ? <SelectBox visibleLabel {...pageSelectProps(rows, rowKey, selection, onSelectionChange)} /> : null}
          {(!cards && hasRows && !page) || toolbar ? (
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {toolbar}
              {!cards && hasRows && !page ? <DensitySwitch density={ownDensity} choose={chooseOwn} /> : null}
            </div>
          ) : null}
        </div>
      ) : null}
      <div className={cn('rounded-lg border border-border bg-surface', cards && 'border-0 bg-transparent')}>
        {body}
        {paging && hasRows ? <Footer paging={paging} /> : null}
      </div>
    </div>
  );
}
