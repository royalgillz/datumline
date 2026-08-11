// The user menu: who is signed in (name, role label, programs), the theme
// choice while the dark-theme gate is open, the keyboard-shortcuts switch,
// the app version, and Sign out. It is a Radix DropdownMenu (role menu):
// Enter, Space or ArrowDown on the trigger opens it, arrow keys move between
// its items, Escape closes it and returns focus to the trigger. The theme
// choice is a group of menuitemradio items. The keyboard-shortcuts switch
// sits inside a menuitem (a menu may own only menu items and groups), so
// the item toggles it from the keyboard and the switch keeps its own role
// and state. The menu is not modal: the page stays in the accessibility
// tree while it is open, and an unavailable Sign out leaves it open.
import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, KeyRound, LogOut } from 'lucide-react';
import { useSession } from '../app/session.jsx';
import { isProgramScoped, isRoleKey } from '../domain/capabilities.js';
import { Button } from '../ui/Button.jsx';
import { APP_VERSION } from '../ui/brand.js';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/DropdownMenu.jsx';
import { Field } from '../ui/Field.jsx';
import { ROLE_LABELS, label } from '../ui/labels.js';
import { Switch } from '../ui/Switch.jsx';
import { cn } from '../ui/cn.js';
import { THEME_CHOICES, getThemeGate, readThemeChoice, setThemeChoice } from '../ui/theme.js';
import { ChangePasswordDialog } from './ChangePasswordDialog.jsx';
import { useShortcutsEnabled } from './preferences.js';

// One session read per boot and signed-in user: the boot keeps SessionUser but not SessionInfo.
const sessionReads = new WeakMap();

/**
 * The session's `SessionInfo.provider` from GET /api/auth/me through the
 * boot, or null until it answers (and with no boot, in the shell preview).
 * shortcut: a second session read; the boot snapshot carrying SessionInfo is the upgrade.
 */
function useSessionProvider(boot, userId) {
  const [provider, setProvider] = useState(null);
  useEffect(() => {
    if (typeof boot?.get !== 'function' || !userId) return undefined;
    let live = true;
    let read = sessionReads.get(boot);
    if (!read || read.userId !== userId) {
      read = { userId, promise: boot.get('/api/auth/me').then((body) => body?.data?.session?.provider ?? null) };
      sessionReads.set(boot, read);
      read.promise.catch(() => sessionReads.delete(boot));
    }
    read.promise.then(
      (value) => live && setProvider(value),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [boot, userId]);
  return provider;
}

/** The reason Sign out is unavailable while no sign-out sequence is wired in (the slice 1 shell preview). */
export const SIGN_OUT_UNAVAILABLE_IN_PREVIEW = 'Sign-out is not available in the shell preview';

const THEME_OPTION_TEXT = Object.freeze({ system: 'System', light: 'Light', dark: 'Dark' });

function initialsOf(name) {
  const parts = String(name ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return '?';
  const first = parts[0][0] ?? '';
  const last = parts.length > 1 ? parts[parts.length - 1][0] ?? '' : '';
  return `${first}${last}`.toUpperCase();
}

/**
 * The programs line: "All programs" only for the Administrator, the one
 * unscoped role key. Every other role key, including a missing or unknown
 * one, shows the user's program codes or "No programs", so the menu never
 * claims a scope IAM did not grant.
 * @spec UI-NAV-SHELL-027
 */
function programsText(user) {
  if (isRoleKey(user?.role) && !isProgramScoped(user.role)) return 'All programs';
  const codes = Array.isArray(user?.programCodes) ? user.programCodes : [];
  return codes.length > 0 ? codes.join(', ') : 'No programs';
}

/**
 * The theme choice (System, Light, Dark): an exclusive choice with every
 * option shown, so a radio group (DropdownMenuRadioGroup of menuitemradio
 * items, labelled "Theme", exactly one checked), applied and stored through
 * the theme module. Rendered only while the dark-theme gate is open.
 * @spec UI-NAV-SHELL-008, UI-DS-THEME-009, UI-DS-THEME-013, UI-DS-THEME-014, UI-DS-A11Y-002
 */
function ThemeChoice() {
  const labelId = useId();
  const [choice, setChoice] = useState(() => readThemeChoice() ?? 'system');
  const choices = THEME_CHOICES.filter((value) => THEME_OPTION_TEXT[value]);
  return (
    <>
      <DropdownMenuLabel id={labelId}>Theme</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        aria-labelledby={labelId}
        value={choice}
        onValueChange={(next) => {
          setChoice(next);
          setThemeChoice(next);
        }}
      >
        {choices.map((value) => (
          <DropdownMenuRadioItem key={value} value={value}>
            {THEME_OPTION_TEXT[value]}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
      {/* Closes the theme group off from the keyboard-shortcuts switch. */}
      <DropdownMenuSeparator />
    </>
  );
}

/**
 * The keyboard-shortcuts switch inside a menu item. Enter or Space on the
 * item, or a click on the item's padding, toggles the switch; a click on the
 * switch or its label toggles it through the switch itself. The menu stays
 * open either way.
 * @spec UI-DS-A11Y-010, UI-NAV-STORE-003
 */
function ShortcutsItem() {
  const [enabled, setEnabled] = useShortcutsEnabled();
  const handledByControl = useRef(false);
  return (
    <DropdownMenuItem
      onClick={(event) => {
        handledByControl.current = Boolean(event.target.closest?.('[data-slot="switch"], label'));
      }}
      onSelect={(event) => {
        event.preventDefault();
        if (handledByControl.current) {
          handledByControl.current = false;
          return;
        }
        setEnabled(!enabled);
      }}
    >
      <Field label="Keyboard shortcuts">
        <Switch tabIndex={-1} checked={enabled} onCheckedChange={(next) => setEnabled(next)} />
      </Field>
    </DropdownMenuItem>
  );
}

/**
 * Sign out. While unavailable it stays focusable, is marked aria-disabled,
 * is described by its visible reason, and selecting it does nothing.
 * @spec UI-NAV-SHELL-007, UI-NAV-DEV-011
 */
function SignOutItem({ onSignOut, unavailableReason }) {
  const reasonId = useId();
  const unavailable = Boolean(unavailableReason);
  return (
    <>
      <DropdownMenuItem
        aria-disabled={unavailable ? 'true' : undefined}
        aria-describedby={unavailable ? reasonId : undefined}
        className={cn(unavailable && 'cursor-not-allowed text-disabled')}
        onSelect={(event) => {
          if (unavailable) {
            event.preventDefault();
            return;
          }
          onSignOut?.();
        }}
      >
        <LogOut aria-hidden="true" focusable="false" className="size-4" />
        Sign out
      </DropdownMenuItem>
      {unavailable ? (
        <div id={reasonId} className="px-3 pb-2 text-caption text-muted">
          {unavailableReason}
        </div>
      ) : null}
    </>
  );
}

/**
 * The user menu trigger (the user's initials and name) and its menu.
 * `signOut` is `{ onSignOut }` once the sign-out sequence exists, or
 * `{ unavailableReason }`; without either, Sign out is unavailable with the
 * shell preview's reason, since slice 1 has no sign-out sequence.
 * "Change password" shows only for a `local` (password-provider) session.
 * @spec UI-NAV-SHELL-007, UI-NAV-SHELL-008, UI-NAV-DEV-011, UI-DS-BRAND-020, UI-DS-A11Y-008, UI-DS-A11Y-010, UI-NAV-SHELL-037
 */
export function UserMenu({ signOut }) {
  const { user, boot } = useSession();
  const provider = useSessionProvider(boot, user?.id);
  const [changingPassword, setChangingPassword] = useState(false);
  const name = user?.name ?? 'Signed-in user';
  const roleLabel = user?.role ? label(ROLE_LABELS, user.role) : null;
  const themeChoiceOpen = getThemeGate() === 'open';
  const onSignOut = signOut?.onSignOut;
  const unavailableReason = onSignOut ? undefined : (signOut?.unavailableReason ?? SIGN_OUT_UNAVAILABLE_IN_PREVIEW);

  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size={36} className="h-10 gap-2 px-2 lg:h-9">
            <span
              aria-hidden="true"
              className="inline-flex size-7 items-center justify-center rounded-full bg-brand-subtle text-caption text-brand"
            >
              {initialsOf(name)}
            </span>
            {/* Top-bar priority: the visible name from 1536 px, the accessible name always. @spec UI-NAV-SHELL-033 */}
            <span className="hidden max-w-40 truncate 2xl:inline">{name}</span>
            <span className="sr-only 2xl:hidden">{name}</span>
            <ChevronDown aria-hidden="true" focusable="false" className="size-4 text-muted max-sm:hidden" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          <div className="flex flex-col gap-1 px-3 py-2">
            <div className="text-body-strong text-text">{name}</div>
            {roleLabel ? <div className="text-sm text-muted">{roleLabel}</div> : null}
            <div className="text-sm text-muted">
              <span>Programs: </span>
              <span>{programsText(user)}</span>
            </div>
          </div>
          <DropdownMenuSeparator />
          {themeChoiceOpen ? <ThemeChoice /> : null}
          <ShortcutsItem />
          <DropdownMenuSeparator />
          {provider === 'local' ? (
            <DropdownMenuItem onSelect={() => setChangingPassword(true)}>
              <KeyRound aria-hidden="true" focusable="false" className="size-4" />
              Change password
            </DropdownMenuItem>
          ) : null}
          <SignOutItem onSignOut={onSignOut} unavailableReason={unavailableReason} />
          <div className="px-3 pt-1 pb-2 text-caption text-muted">Version {APP_VERSION}</div>
        </DropdownMenuContent>
      </DropdownMenu>
      {provider === 'local' ? <ChangePasswordDialog open={changingPassword} onClose={() => setChangingPassword(false)} /> : null}
    </>
  );
}
