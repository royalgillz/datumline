// The signed-in session as the shell and pages see it. In slice 1 the shell
// preview provides a fixture session; from slice 2 IAM and DATA feed it, and
// from slice 3 it also carries the page's boot and its state, so shell parts
// reach the server only through the boot (DATA-LOAD-032).
import { createContext, useContext, useMemo } from 'react';

const EMPTY_SESSION = Object.freeze({
  user: null,
  capabilities: Object.freeze([]),
  branding: null,
  environmentName: null,
  boot: null,
  state: null,
});

const SessionContext = createContext(EMPTY_SESSION);

/**
 * Provide the session `{ user, capabilities, branding, environmentName, boot,
 * state }`, either as one `value` or as individual props. `boot` is the
 * page's boot (null outside the booted app: the shell preview, component
 * tests) and `state` the boot state (`ready`, `refreshing`,
 * `session_expired`, `revalidating` and the others of the boot snapshot).
 * @spec UI-NAV-BOOT-019, UI-NAV-BOOT-030
 */
export function SessionProvider({ value, user, capabilities, branding, environmentName, boot, state, children }) {
  const session = useMemo(() => {
    const source = value ?? { user, capabilities, branding, environmentName, boot, state };
    return {
      user: source.user ?? null,
      capabilities: source.capabilities ?? EMPTY_SESSION.capabilities,
      branding: source.branding ?? null,
      environmentName: source.environmentName ?? null,
      boot: source.boot ?? null,
      state: source.state ?? null,
    };
  }, [value, user, capabilities, branding, environmentName, boot, state]);
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}

/** The current session; no user, no capabilities and no boot outside a provider. */
export function useSession() {
  return useContext(SessionContext);
}
