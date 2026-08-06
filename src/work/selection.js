// The bulk selection of one evaluation list (work-queues design, Bulk Actions
// and Export: Selection scope; Module Map `src/work/selection.js`).
//
//   useTableSelection(listKey) -> { ids, rows, matched, toggle, selectPage, selectMatching, clear, fromTable, drop }
//     ids        Map of evaluation ID to the version seen when the row was selected
//     rows       the selected EvaluationSummary rows as seen at selection
//     matched    true after selectMatching, until the selection is changed another way
//     fromTable(next, pageRows)  apply DataTable's next Map, taking added rows from the shown page
//     drop(idList)               remove rows (a revoked row leaves the selection)
//
// `listKey` names the list, its filters, sort and view, never the cursor: a new
// key starts an empty selection, so the selection survives cursor paging only.
import { useMemo, useState } from 'react';

const EMPTY = new Map();

/** @spec UI-WORK-BULK-007, UI-WORK-BULK-008, UI-WORK-BULK-009, UI-WORK-BULK-011 */
export function useTableSelection(listKey) {
  const [state, setState] = useState(() => ({ key: listKey, rows: EMPTY, matched: false }));
  // A new list key starts empty in this very render (derived state), never one render late.
  const current = state.key === listKey ? state : { key: listKey, rows: EMPTY, matched: false };
  if (current !== state) setState(current);

  return useMemo(() => {
    const change = (fn, matched = false) => setState((prev) => ({ key: listKey, rows: fn(new Map(prev.key === listKey ? prev.rows : EMPTY)), matched }));
    return {
      ids: new Map([...current.rows].map(([id, row]) => [id, row.version])),
      rows: [...current.rows.values()],
      matched: current.matched,
      toggle: (row) => change((map) => (map.delete(row.id) ? map : map.set(row.id, row))),
      selectPage: (pageRows) => change((map) => pageRows.reduce((m, row) => (m.has(row.id) ? m : m.set(row.id, row)), map)),
      selectMatching: (matchRows) => change(() => new Map(matchRows.map((row) => [row.id, row])), true),
      clear: () => change(() => new Map()),
      fromTable: (next, pageRows) =>
        change((map) => {
          for (const id of [...map.keys()]) if (!next.has(id)) map.delete(id);
          for (const row of pageRows) if (next.has(row.id) && !map.has(row.id)) map.set(row.id, row);
          return map;
        }),
      drop: (idList) => change((map) => (idList.forEach((id) => map.delete(id)), map), current.matched),
    };
  }, [current, listKey]);
}
