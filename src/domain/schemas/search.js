// UI-NAV's records search request schema in the shared domain module
// (shell-and-navigation design: Global Search and Command Palette, Search
// read model). Checked through DATA's `validate`; strict, so any other key is
// refused at its own path.
//
// `q` is trimmed and must keep at least 2 characters. The "unless it is a
// whole record ID" exception needs no rule of its own: every record ID
// format (`EV-<n>`, `<PREFIX>-<ULID>`, a program code) is at least 2
// characters long.
//
// Pure module: zod is the one third-party import.
// @spec UI-NAV-SEARCH-021, UI-NAV-SEARCH-015
import { z } from 'zod';

/** The result types of a search, each a shared entity key (`flag` for MDATA flags). */
export const SEARCH_TYPES = Object.freeze(['evaluation', 'care_navigator', 'recurrence_case', 'program', 'flag', 'user']);

export const searchRecordsRequest = z.strictObject({
  q: z.string().trim().min(2),
  types: z.array(z.enum(SEARCH_TYPES)).optional(),
  limit: z.number().int().min(1).max(50).default(5),
});
