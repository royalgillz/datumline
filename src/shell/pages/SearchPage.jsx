// The search page at #/search?type= (shell-and-navigation design, Global
// Search and Command Palette): grouped results with type chips, a count per
// type and "Show more", each result an EntityLink. The search text lives only
// in the history state of the #/search entry (written with replaceState), so
// Back and Forward restore it within the tab and it never reaches the address
// bar, the history list or browser storage; the text travels to the server
// only in the body of POST /api/search/queries/records.
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../ui/Button.jsx';
import { EmptyState } from '../../ui/EmptyState.jsx';
import { EntityLink } from '../../ui/EntityLink.jsx';
import { Field } from '../../ui/Field.jsx';
import { Input } from '../../ui/Input.jsx';
import { MrnText } from '../../ui/MrnText.jsx';
import { PageHeader } from '../../ui/PageHeader.jsx';
import { SegmentedControl } from '../../ui/RadioGroup.jsx';
import { Spinner } from '../../ui/Spinner.jsx';
import { label, SEARCH_TYPE_LABELS } from '../../ui/labels.js';
import { useShellBoot } from '../NotificationBell.jsx';
import { useRouter } from '../router.jsx';
import { buildQuery } from '../routes.js';

export const SEARCH_PATH = '/api/search/queries/records';
const PAGE_LIMIT = 50;
const GROUP_PREVIEW = 5;
const DEBOUNCE_MS = 150;
const STATE_KEY = 'groundlineSearch';
const ALL_TYPES = 'all'; // the SegmentedControl value of the all-types view

// One value per page load: history state survives a reload in the browser,
// so text written by an earlier load is ignored and a reload shows an empty
// search box.
const PAGE_LOAD = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Math.random());
const textListeners = new Set();

/** The search text held in the current history entry by this page load, or "". */
export function readSearchText() {
  const held = typeof window === 'undefined' ? null : window.history.state?.[STATE_KEY];
  return held && held.load === PAGE_LOAD && typeof held.text === 'string' ? held.text : '';
}

/** Hold `text` in the current history entry's state (replaceState, no URL change). */
export function writeSearchText(text) {
  const state = window.history.state;
  window.history.replaceState({ ...(state && typeof state === 'object' ? state : {}), [STATE_KEY]: { text, load: PAGE_LOAD } }, '');
  for (const listener of [...textListeners]) listener(text);
}

/** "Exact MRN match" with the masked MRN as sent, for a result matched on its MRN. */
export function MrnMatch({ result }) {
  if (result.matchedBy !== 'mrn' || typeof result.mrnMasked !== 'string') return null;
  return (
    <>
      <MrnText view={{ mrnMasked: result.mrnMasked }} />
      <span className="text-muted">Exact MRN match</span>
    </>
  );
}

function ResultRow({ result }) {
  const { type, id, extra } = result.entity ?? {};
  return (
    <li className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2">
      <EntityLink type={type} id={id} extra={extra} label={result.label && result.label !== id ? result.label : undefined} />
      {result.secondary ? <span className="text-sm text-muted">{result.secondary}</span> : null}
      <span className="flex items-baseline gap-2 text-sm">
        <MrnMatch result={result} />
      </span>
    </li>
  );
}

/**
 * The search page: the search box, the type chips with their counts, and the
 * result groups. `query.type` selects one type.
 * @spec UI-NAV-ROUTE-028, UI-NAV-SPAGE-001, UI-NAV-SPAGE-002, UI-NAV-SPAGE-003, UI-NAV-SPAGE-004, UI-NAV-SPAGE-005, UI-NAV-SPAGE-006, UI-NAV-SPAGE-007
 * @spec UI-NAV-SEARCH-009, UI-NAV-SEARCH-016, UI-NAV-URL-006, UI-NAV-URL-008, UI-NAV-URL-009, IAM-MRN-025
 */
export function SearchPage({ query }) {
  const { boot } = useShellBoot();
  const { navigate } = useRouter();
  const [text, setText] = useState(readSearchText);
  const [found, setFound] = useState(null); // { q, groups } | { q, failure }
  const [attempt, setAttempt] = useState(0);
  const latest = useRef('');
  const selectedType = query?.type ?? null;
  const q = text.trim();

  // Back or Forward between #/search entries, and "Search all" while this page is shown.
  useEffect(() => {
    const sync = () => setText(readSearchText());
    textListeners.add(setText);
    window.addEventListener('popstate', sync);
    return () => {
      textListeners.delete(setText);
      window.removeEventListener('popstate', sync);
    };
  }, []);

  useEffect(() => {
    latest.current = q;
    if (!boot || q.length < 2) return undefined;
    const timer = setTimeout(() => {
      boot.post(SEARCH_PATH, { q, limit: PAGE_LIMIT }).then(
        (body) => latest.current === q && setFound({ q, groups: body?.data?.groups ?? [] }),
        (failure) => latest.current === q && setFound({ q, failure }),
      );
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [boot, q, attempt]);

  function onChange(event) {
    setText(event.target.value);
    writeSearchText(event.target.value);
  }

  function selectType(type) {
    navigate(`#/search${buildQuery({ type: type ?? undefined })}`, { replace: true });
  }

  const current = found && found.q === q ? found : null;
  const groups = current?.groups ?? [];
  const shown = selectedType ? groups.filter((group) => group.type === selectedType) : groups;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Search" />
      <Field label="Search records" className="max-w-xl">
        <Input type="search" placeholder="ID, MRN, name or code" autoComplete="off" value={text} onChange={onChange} />
      </Field>
      {q.length < 2 ? (
        <p className="text-sm text-muted">Type at least 2 characters, or a whole record ID.</p>
      ) : !current ? (
        boot ? <Spinner label="Searching" /> : null
      ) : current.failure ? (
        <EmptyState
          variant="error"
          title="Search could not be completed"
          error={{ message: current.failure.message, details: { requestId: current.failure.requestId } }}
          onRetry={() => {
            setFound(null);
            setAttempt((n) => n + 1);
          }}
        />
      ) : groups.length === 0 ? (
        <EmptyState variant="no-results" description="No record matches this search." />
      ) : (
        <>
          <SegmentedControl
            label="Result type"
            labelHidden
            value={selectedType ?? ALL_TYPES}
            onValueChange={(value) => selectType(value === ALL_TYPES ? null : value)}
            options={[
              { value: ALL_TYPES, label: 'All' },
              ...groups.map((group) => ({
                value: group.type,
                label: (
                  <>
                    {label(SEARCH_TYPE_LABELS, group.type)} <span className="ml-1 tabular-nums">{group.total}</span>
                  </>
                ),
              })),
            ]}
          />
          {shown.map((group) => {
            const visible = selectedType ? group.items : group.items.slice(0, GROUP_PREVIEW);
            const typeLabel = label(SEARCH_TYPE_LABELS, group.type);
            return (
              <section key={group.type} aria-labelledby={`search-group-${group.type}`} className="flex flex-col gap-1">
                <h2 id={`search-group-${group.type}`} className="text-h3">
                  {typeLabel} <span className="font-normal text-muted tabular-nums">{group.total}</span>
                </h2>
                <ul className="flex flex-col divide-y divide-border">
                  {visible.map((result) => (
                    <ResultRow key={`${result.entity?.type}:${result.entity?.id}`} result={result} />
                  ))}
                </ul>
                {group.total > visible.length ? (
                  selectedType ? (
                    <p className="text-sm text-muted">
                      Showing {visible.length} of {group.total}. Add to the search text to narrow the results.
                    </p>
                  ) : (
                    <Button variant="link" size={32} className="self-start" onClick={() => selectType(group.type)}>
                      Show more {typeLabel.toLowerCase()}
                    </Button>
                  )
                ) : null}
              </section>
            );
          })}
        </>
      )}
    </div>
  );
}
