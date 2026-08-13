// The shared layout classes of the every-screen rules (design-system design,
// Page patterns): one class string per rule, so every list, page and Sheet
// draws the same value.

/** A link in a table cell: `--brand` text, underlined (Links in table cells). */
// @spec UI-DS-PAGE-020
export const CELL_LINK = 'text-brand underline underline-offset-2 hover:no-underline';

/** A definition list's grid: one 16rem term column from 640 px, stacked below (Definition lists). */
// @spec UI-DS-PAGE-021
export const TERM_COLUMNS = 'grid grid-cols-1 gap-x-8 gap-y-3 sm:grid-cols-[16rem_minmax(0,1fr)]';

/** The reading width of a page of definition-list cards, its page header inside the same cap (Content width). */
// @spec UI-DS-PAGE-018
export const READING_WIDTH = 'max-w-[64rem]';
