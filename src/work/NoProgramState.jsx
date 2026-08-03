// IAM's no-program state on the program-scoped work pages (identity-access
// design, Scope: "No programs assigned"; work-queues design, Module Map).
import { useSession } from '../app/session.jsx';
import { isProgramScoped } from '../domain/capabilities.js';
import { EmptyState } from '../ui/EmptyState.jsx';

/**
 * True while the signed-in user holds a program-scoped role with an empty
 * `programCodes`; the Administrator's list is always empty and never counts.
 * @spec IAM-SCOPE-009, UI-NAV-BOOT-018
 */
export function useNoProgram() {
  const { user } = useSession();
  return Boolean(user) && isProgramScoped(user.role) && (user.programCodes ?? []).length === 0;
}

/** @spec IAM-SCOPE-009, UI-NAV-BOOT-018 */
export function NoProgramState() {
  return <EmptyState variant="no-access" title="No program assigned" description="You are not assigned to any program yet, so there is nothing to show here. An Administrator can assign you to a program." />;
}
