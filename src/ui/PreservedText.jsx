// PreservedText: read-only block showing text the user typed for an action
// that can no longer be sent, with "Copy text" and "Dismiss". It stays on
// screen until the user dismisses it.
import { useState } from 'react';
import { cn } from './cn.js';
import { Button } from './Button.jsx';

// Copies text to the clipboard; resolves true on success, false otherwise.
export async function copyToClipboard(text) {
  try {
    if (!globalThis.navigator?.clipboard?.writeText) return false;
    await globalThis.navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// @spec UI-DS-FEED-014, UI-DS-FEED-015
export function PreservedText({ text, title, onDismiss, className, ref, ...props }) {
  const [dismissed, setDismissed] = useState(false);
  const [copyState, setCopyState] = useState('idle');

  if (dismissed) return null;

  const copy = async () => {
    setCopyState((await copyToClipboard(text ?? '')) ? 'copied' : 'failed');
  };

  const dismiss = () => {
    setDismissed(true);
    onDismiss?.();
  };

  return (
    <div ref={ref} {...props} className={cn('flex flex-col gap-2 rounded-lg border bg-surface p-4', className)}>
      {title ? <p className="font-semibold">{title}</p> : null}
      <div className="whitespace-pre-wrap break-words rounded-md bg-bg px-3 py-2 text-sm">{text}</div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size={32} onClick={copy}>
          Copy text
        </Button>
        <Button variant="ghost" size={32} onClick={dismiss}>
          Dismiss
        </Button>
        <span role="status" className="text-sm text-muted">
          {copyState === 'copied' ? 'Copied' : null}
          {copyState === 'failed' ? 'Could not copy. Select the text and copy it yourself.' : null}
        </span>
      </div>
    </div>
  );
}
