// The forced-navigation dialog (shell-and-navigation design, Forced
// navigation): a move the user did not choose waits behind it while forms are
// dirty. It cannot be cancelled: no close button, no Escape, no scrim close.
import { Button } from '../ui/Button.jsx';
import { Dialog } from '../ui/Dialog.jsx';
import { PreservedText } from '../ui/PreservedText.jsx';

/**
 * "{reason}. Your unsaved work cannot be sent from here." with one
 * PreservedText block (Copy text) per dirty form, `{ id, label, text }`, and a
 * single Continue.
 * @spec UI-NAV-FORCED-005, UI-NAV-FORCED-006, UI-NAV-FORCED-007, UI-NAV-FORCED-008
 */
export function ForcedNavigationDialog({ reason, forms, onContinue }) {
  return (
    <Dialog
      open
      dismissible={false}
      title="Copy your unsaved work"
      description={`${reason}. Your unsaved work cannot be sent from here.`}
      footer={<Button onClick={onContinue}>Continue</Button>}
    >
      <div className="flex flex-col gap-3">
        {forms.map((form) => (
          <PreservedText key={form.id} title={form.label} text={form.text} />
        ))}
      </div>
    </Dialog>
  );
}
