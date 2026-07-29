// cn(): the one class composer for every primitive. clsx joins conditional
// class inputs; tailwind-merge resolves conflicts so a later (caller) class
// overrides a conflicting default deterministically.
//
// The type scale is defined as Tailwind --text-* theme sizes (index.css), so
// its classes are text-caption, text-h2 and so on. Unextended, tailwind-merge
// reads an unknown text-* class as a colour and drops it beside text-muted;
// the extension names them as font sizes.
import { clsx } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

const TYPE_SCALE = ['display', 'h1', 'h2', 'h3', 'body', 'body-strong', 'small', 'caption', 'overline'];

const twMerge = extendTailwindMerge({ extend: { theme: { text: TYPE_SCALE } } });

// @spec UI-DS-PRIM-002, UI-DS-PRIM-018
export function cn(...inputs) {
  return twMerge(clsx(inputs));
}
