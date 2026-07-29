import { ShieldOff } from 'lucide-react';
import { ShellMessage } from './ShellMessage.jsx';

/**
 * A route the user's capabilities do not permit: an explanation and a link to
 * My Work. The shell never redirects silently.
 * @spec UI-NAV-GUARD-003, UI-NAV-GUARD-004
 */
export function NotPermittedPage() {
  return (
    <ShellMessage icon={ShieldOff} title="This page is not available for your role">
      Your access does not include this page. An Administrator can change your access.
    </ShellMessage>
  );
}
