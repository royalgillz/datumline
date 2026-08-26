// The command palette and its top-bar search trigger (shell-and-navigation
// design, Global Search and Command Palette; Keyboard Shortcuts): a cmdk
// combobox in the UI-DS Dialog with the Actions, Pages, Records and Recent
// groups and "Search all". Ctrl+K or Cmd+K opens it anywhere in the app shell;
// `/` opens it while the keyboard-shortcuts switch is on and focus is not in a
// text field. Search text travels only in the body of
// POST /api/search/queries/records and stays in memory while the palette is
// shown.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Command } from 'cmdk';
import { Search } from 'lucide-react';
import { useSession } from '../app/session.jsx';
import { isProgramScoped } from '../domain/capabilities.js';
import { isEvaluationId, isPrefixedId } from '../domain/ids.js';
import { Button } from '../ui/Button.jsx';
import { Dialog } from '../ui/Dialog.jsx';
import { Kbd } from '../ui/Kbd.jsx';
import { readStored, writeStored } from '../ui/storage.js';
import { getThemeGate, setThemeChoice } from '../ui/theme.js';
import { markAllRead, useOptionalToast, useShellBoot } from './NotificationBell.jsx';
import { navForCapabilities } from './nav.js';
import { MrnMatch, SEARCH_PATH, writeSearchText } from './pages/SearchPage.jsx';
import { caseLabel, label as labelOf, SEARCH_TYPE_LABELS } from '../ui/labels.js';
import { SHORTCUTS_KEY } from './preferences.js';
import { dropRecent, readRecent } from './recent.js';
import { useRouter } from './router.jsx';
import { canOpenRoute, routeById, routeFor } from './routes.js';

const PALETTE_LIMIT = 5;
const DEBOUNCE_MS = 150;

/** The collection read for the labels of each Recent reference type. */
// The URL path of each Recent reference type's standard read (DATA's kebab-case collection paths).
const RECENT_COLLECTIONS = Object.freeze({
  evaluation: 'evaluations',
  care_navigator: 'care-navigators',
  recurrence_case: 'recurrence-cases',
  sla_configuration_request: 'sla-configuration-requests',
  breach_category_change_set: 'breach-category-change-sets',
  user: 'users',
  program: 'programs',
});

/** The prefixed record ID formats a whole-ID jump accepts (evaluations use EV-<n>). */
const ID_PREFIX_TYPES = Object.freeze([
  ['RC', 'recurrence_case'],
  ['CN', 'care_navigator'],
  ['USR', 'user'],
  ['SCR', 'sla_configuration_request'],
  ['BCS', 'breach_category_change_set'],
]);

const THEME_OPTIONS = Object.freeze([
  ['system', 'System'],
  ['light', 'Light'],
  ['dark', 'Dark'],
]);

const NON_TEXT_INPUTS = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);

/** The reference a whole record ID names, or null (program codes are not jumped to: they read as words). */
export function wholeIdRef(text) {
  if (isEvaluationId(text)) return { type: 'evaluation', id: text };
  const found = ID_PREFIX_TYPES.find(([prefix]) => isPrefixedId(text, prefix));
  return found ? { type: found[1], id: text } : null;
}

/** True for a focused element that takes typed text. */
export function isTextField(element) {
  if (!element || element.nodeType !== 1) return false;
  if (element.isContentEditable) return true;
  const tag = element.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return tag === 'INPUT' && !NON_TEXT_INPUTS.has(String(element.type || 'text').toLowerCase());
}

function isMacLike() {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '');
}

/** Opens on Ctrl+K or Cmd+K, and on `/` with the switch on and focus outside text fields and modal dialogs. */
function usePaletteShortcuts(open) {
  useEffect(() => {
    if (!open) return undefined;
    function onKeyDown(event) {
      if (event.defaultPrevented || event.altKey) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        open();
        return;
      }
      if (event.key !== '/' || event.ctrlKey || event.metaKey) return;
      // Read at each press, so the user-menu switch applies at once.
      if (readStored(SHORTCUTS_KEY) === 'off' || isTextField(event.target)) return;
      if (event.target?.closest?.('[role="dialog"][aria-modal="true"]')) return;
      event.preventDefault();
      open();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);
}

/**
 * Server results for the trimmed query, sent 150 ms after the last keystroke
 * (counted from its keyup, through the returned `onKeyUp`); null while none
 * apply.
 */
function useRecordSearch(boot, open, q) {
  const [found, setFound] = useState(null);
  const latest = useRef('');
  const lastKeyAt = useRef(0);
  useEffect(() => {
    latest.current = q;
    if (!open || !boot || !(q.length >= 2 || wholeIdRef(q))) return undefined;
    let timer;
    const fire = () => {
      const wait = lastKeyAt.current + DEBOUNCE_MS - Date.now();
      if (wait > 0) {
        timer = setTimeout(fire, wait);
        return;
      }
      boot.post(SEARCH_PATH, { q, limit: PALETTE_LIMIT }).then(
        (body) => latest.current === q && setFound({ q, groups: body?.data?.groups ?? [] }),
        () => latest.current === q && setFound({ q, failed: true }),
      );
    };
    timer = setTimeout(fire, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [boot, open, q]);
  const onKeyUp = () => {
    lastKeyAt.current = Date.now();
  };
  return [found && found.q === q ? found : null, onKeyUp];
}

/**
 * The label of a record from a Recent `?ids=` read: a recurrence case's display label (the Care Navigator's current
 * name from the bootstrap, the flag code, and the program code for a reader of more than one program), else its name.
 */
function recentLabel(collection, record, bootstrap, user) {
  if (collection !== RECENT_COLLECTIONS.recurrence_case) return record.name ?? record.id;
  const careNavigatorName = (bootstrap?.careNavigators ?? []).find((cn) => cn.id === record.careNavigatorId)?.name ?? record.careNavigatorId;
  const withProgram = user && !isProgramScoped(user.role) ? (bootstrap?.programs ?? []).length > 1 : (user?.programCodes ?? []).length > 1;
  return caseLabel({ careNavigatorName, flagCode: record.flagCode, programCode: record.programCode }, { withProgram });
}

/**
 * The labelled Recent references, read for this user when the palette opens; drops those the server lists as missing.
 * @spec UI-NAV-RECENT-003, UI-NAV-RECENT-004, UI-NAV-RECENT-008
 */
function useRecent(boot, open, user, bootstrap) {
  const userId = user?.id;
  // The shell's held bootstrap, read when the answers arrive (it stays through a session expiry).
  const shownBootstrap = useRef(bootstrap);
  shownBootstrap.current = bootstrap;
  const [recent, setRecent] = useState([]);
  useEffect(() => {
    if (!open || !boot || !userId) return undefined;
    let current = true;
    const refs = readRecent(userId);
    const byCollection = new Map();
    for (const ref of refs) {
      const collection = RECENT_COLLECTIONS[ref.type];
      if (!collection) continue;
      if (!byCollection.has(collection)) byCollection.set(collection, []);
      byCollection.get(collection).push(ref.id);
    }
    Promise.all(
      [...byCollection].map(([collection, ids]) =>
        boot.get(`/api/${collection}?ids=${ids.map(encodeURIComponent).join(',')}`).then(
          (body) => ({ collection, records: body?.data ?? [], missing: body?.meta?.missing ?? [] }),
          () => ({ collection, records: [], missing: [] }),
        ),
      ),
    ).then((answers) => {
      if (!current) return;
      const labels = new Map();
      const missing = [];
      const bootstrap = shownBootstrap.current ?? null;
      for (const { collection, records, missing: gone } of answers) {
        for (const record of records) labels.set(`${collection}:${record.id}`, recentLabel(collection, record, bootstrap, user));
        for (const id of gone) missing.push(`${collection}:${id}`);
      }
      const keyOf = (ref) => `${RECENT_COLLECTIONS[ref.type]}:${ref.id}`;
      const dropped = refs.filter((ref) => missing.includes(keyOf(ref)));
      if (dropped.length > 0) dropRecent(userId, dropped);
      setRecent(refs.filter((ref) => !dropped.includes(ref)).map((ref) => ({ ...ref, label: labels.get(keyOf(ref)) ?? ref.id })));
    });
    return () => {
      current = false;
    };
    // The user is read once per open; its ID keys the list.
  }, [boot, open, userId]);
  return open ? recent : [];
}

/**
 * A ref callback for Command.List that keeps the input's
 * aria-activedescendant on the option cmdk marks selected.
 * shortcut: cmdk 1.1.1 computes its selectedItemId before the selected option
 * re-renders when it selects the first option on its own (on open and after
 * typing), leaving the attribute empty or stale; drop this once cmdk fixes it.
 */
function useActiveDescendantSync(inputRef) {
  const observer = useRef(null);
  return useCallback((list) => {
    observer.current?.disconnect();
    observer.current = null;
    const input = inputRef.current;
    if (!list || !input) return;
    const sync = () => {
      const id = list.querySelector('[cmdk-item][aria-selected="true"]')?.id ?? null;
      if (input.getAttribute('aria-activedescendant') === id) return;
      if (id) input.setAttribute('aria-activedescendant', id);
      else input.removeAttribute('aria-activedescendant');
    };
    observer.current = new MutationObserver(sync);
    observer.current.observe(list, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-selected'] });
    observer.current.observe(input, { attributes: true, attributeFilter: ['aria-activedescendant'] });
    sync();
  }, [inputRef]);
}

function Group({ heading, children }) {
  return (
    <Command.Group
      heading={heading}
      className="px-1 py-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-caption [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted"
    >
      {children}
    </Command.Group>
  );
}

function Item({ value, onSelect, children }) {
  return (
    <Command.Item
      value={value}
      onSelect={onSelect}
      className="flex cursor-pointer items-center gap-3 rounded-md px-2 py-2 text-sm text-text data-[selected=true]:bg-bg"
    >
      {children}
    </Command.Item>
  );
}

// A recurrence case shows its label alone: UI-DS keeps the stored RC- ID to the case page's metadata line.
// @spec UI-NAV-PALETTE-017
function RecordText({ label, id, type, secondary, result }) {
  return (
    <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
      <span>{label}</span>
      {id && id !== label && type !== 'recurrence_case' ? <span className="font-mono text-caption text-muted">{id}</span> : null}
      <span className="text-caption text-muted">{labelOf(SEARCH_TYPE_LABELS, type)}</span>
      {secondary ? <span className="text-caption text-muted">{secondary}</span> : null}
      {result ? <MrnMatch result={result} /> : null}
    </span>
  );
}

/**
 * The top-bar search trigger with its shortcut, and the palette it opens.
 * Rendered only in the booted app.
 * @spec UI-NAV-SHELL-003, UI-NAV-PALETTE-001, UI-NAV-PALETTE-002, UI-NAV-PALETTE-003, UI-NAV-PALETTE-004, UI-NAV-PALETTE-005, UI-NAV-PALETTE-006, UI-NAV-PALETTE-007, UI-NAV-PALETTE-008
 * @spec UI-NAV-PALETTE-009, UI-NAV-PALETTE-010, UI-NAV-PALETTE-011, UI-NAV-PALETTE-012, UI-NAV-PALETTE-013, UI-NAV-PALETTE-014, UI-NAV-PALETTE-015, UI-NAV-PALETTE-016
 * @spec UI-NAV-RECENT-003, UI-NAV-RECENT-004, UI-NAV-RECENT-006, UI-NAV-RECENT-007, UI-NAV-SEARCH-009, UI-NAV-SEARCH-016, UI-NAV-URL-006, UI-NAV-URL-007, UI-NAV-URL-008, UI-NAV-URL-009
 * @spec IAM-MRN-025, UI-DS-THEME-010, UI-DS-THEME-018, UI-DS-STYLE-012
 */
export function CommandPalette() {
  const { boot, snapshot } = useShellBoot();
  const { user, capabilities, state } = useSession();
  // The palette opens only while the client is Ready (the shell also shows Refreshing and the re-authentication states).
  const ready = Boolean(boot) && state === 'ready';
  const { navigate } = useRouter();
  const toast = useOptionalToast();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState('root');
  const restoreFocus = useRef(null);
  const inputRef = useRef(null);
  const listRef = useActiveDescendantSync(inputRef);
  const q = query.trim();
  const [found, onSearchKeyUp] = useRecordSearch(boot, open, q);
  const recent = useRecent(boot, open, user, snapshot?.bootstrap);

  const show = useRef(null);
  show.current = () => {
    if (open) return;
    restoreFocus.current = document.activeElement;
    setQuery('');
    setPage('root');
    setOpen(true);
  };
  const [openPalette] = useState(() => () => show.current());
  usePaletteShortcuts(ready ? openPalette : null);
  useEffect(() => {
    if (!ready) setOpen(false);
  }, [ready]);
  if (!boot) return null;

  function close() {
    setOpen(false);
  }

  function go(to) {
    close();
    navigate(to);
  }

  const lower = q.toLowerCase();
  const matches = (text) => text.toLowerCase().includes(lower);
  const shortcutsOn = readStored(SHORTCUTS_KEY) !== 'off';
  const actions = [
    canOpenRoute(routeById('evaluations.new'), capabilities) && { key: 'new', text: 'New evaluation', run: () => go('#/evaluations/new') },
    { key: 'work', text: 'Go to My Work', run: () => go('#/work') },
    canOpenRoute(routeById('pipeline'), capabilities) && { key: 'pipeline', text: 'Open pipeline', run: () => go('#/pipeline') },
    {
      key: 'read',
      text: 'Mark all notifications read',
      run: () => {
        close();
        markAllRead(boot, toast, boot.notifications?.getSnapshot()?.latest?.[0]?.id);
      },
    },
    getThemeGate() === 'open' && {
      key: 'theme',
      text: 'Switch theme',
      run: () => {
        setQuery('');
        setPage('theme');
      },
    },
    {
      key: 'shortcuts',
      text: shortcutsOn ? 'Keyboard shortcuts: turn off' : 'Keyboard shortcuts: turn on',
      run: () => {
        writeStored(SHORTCUTS_KEY, shortcutsOn ? 'off' : 'on');
        close();
      },
    },
  ].filter((action) => action && matches(action.text));
  const pages = q === '' ? [] : navForCapabilities(capabilities).flatMap((group) => group.items).filter((item) => matches(item.label));
  const records = (found?.groups ?? []).flatMap((group) => group.items.map((result) => ({ ...result, groupType: group.type })));

  function onKeyDown(event) {
    const ref = event.key === 'Enter' ? wholeIdRef(q) : null;
    if (!ref) return;
    event.preventDefault();
    go(routeFor(ref));
  }

  function searchAll() {
    close();
    navigate('#/search');
    writeSearchText(q);
  }

  return (
    <>
      <Button
        variant="secondary"
        size={36}
        className="w-10 shrink-0 px-0 text-muted 2xl:w-auto 2xl:min-w-48 2xl:justify-start 2xl:px-3"
        disabled={!ready}
        onClick={openPalette}
        title={`Search (${isMacLike() ? '⌘ K' : 'Ctrl K'})`}
        aria-keyshortcuts={isMacLike() ? 'Meta+K' : 'Control+K'}
      >
        <Search aria-hidden="true" focusable="false" className="size-4" />
        {/* Top-bar priority: the word and the shortcut from 1536 px, the icon alone below (the shortcut in the tooltip). @spec UI-NAV-SHELL-033 */}
        <span className="sr-only 2xl:not-sr-only">Search</span>
        <Kbd className="ml-auto max-2xl:hidden">{isMacLike() ? '⌘ K' : 'Ctrl K'}</Kbd>
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={<span className="sr-only">Search and commands</span>}
        className="top-[15vh] max-w-xl translate-y-0 gap-2 p-3 shadow-e2"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          inputRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          // The palette has no Radix trigger: focus returns to what had it before.
          event.preventDefault();
          if (restoreFocus.current?.isConnected) restoreFocus.current.focus();
        }}
      >
        <Command label="Search and commands" shouldFilter={false} loop onKeyDown={onKeyDown} className="flex flex-col gap-2">
          <Command.Input
            ref={inputRef}
            value={query}
            onValueChange={setQuery}
            onKeyUp={onSearchKeyUp}
            placeholder={page === 'theme' ? 'Choose a theme' : 'Search records or type a command'}
            className="h-10 w-full rounded-md border border-control bg-surface px-3 text-sm text-text placeholder:text-muted"
          />
          <Command.List ref={listRef} className="max-h-[60vh] overflow-y-auto">
            {page === 'theme' ? (
              <Group heading="Theme">
                {THEME_OPTIONS.filter(([, text]) => matches(text)).map(([choice, text]) => (
                  <Item
                    key={choice}
                    value={`theme-${choice}`}
                    onSelect={() => {
                      setThemeChoice(choice);
                      close();
                    }}
                  >
                    {text}
                  </Item>
                ))}
              </Group>
            ) : (
              <>
                {actions.length > 0 ? (
                  <Group heading="Actions">
                    {actions.map((action) => (
                      <Item key={action.key} value={`action-${action.key}`} onSelect={action.run}>
                        {action.text}
                      </Item>
                    ))}
                  </Group>
                ) : null}
                {pages.length > 0 ? (
                  <Group heading="Pages">
                    {pages.map((item) => (
                      <Item key={item.key} value={`page-${item.key}`} onSelect={() => go(item.route)}>
                        {item.label}
                      </Item>
                    ))}
                  </Group>
                ) : null}
                {records.length > 0 ? (
                  <Group heading="Records">
                    {records.map((result) => (
                      <Item
                        key={`${result.entity.type}:${result.entity.id}`}
                        value={`record-${result.entity.type}-${result.entity.id}`}
                        onSelect={() => go(routeFor(result.entity))}
                      >
                        <RecordText label={result.label} id={result.entity.id} type={result.groupType} secondary={result.secondary} result={result} />
                      </Item>
                    ))}
                  </Group>
                ) : null}
                {found?.failed ? <p className="px-3 py-2 text-caption text-muted">Records could not be searched. Try again.</p> : null}
                {recent.length > 0 ? (
                  <Group heading="Recent">
                    {recent.map((ref) => (
                      <Item key={`${ref.type}:${ref.id}`} value={`recent-${ref.type}-${ref.id}`} onSelect={() => go(routeFor(ref))}>
                        <RecordText label={ref.label} id={ref.id} type={ref.type} />
                      </Item>
                    ))}
                  </Group>
                ) : null}
                {q !== '' ? (
                  <Item value="search-all" onSelect={searchAll}>
                    <Search aria-hidden="true" focusable="false" className="size-4 text-muted" />
                    Search all for “{q}”
                  </Item>
                ) : null}
              </>
            )}
          </Command.List>
        </Command>
      </Dialog>
    </>
  );
}
