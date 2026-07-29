import { Compass } from 'lucide-react';
import { ShellMessage } from './ShellMessage.jsx';

/**
 * A hash that matches no route: an explanation and a link to My Work, with no
 * redirect.
 * @spec UI-NAV-ROUTE-030
 */
export function NotFoundPage() {
  return (
    <ShellMessage icon={Compass} title="This page does not exist">
      The address may be mistyped, or the link that led here may be out of date.
    </ShellMessage>
  );
}
