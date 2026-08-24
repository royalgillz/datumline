// The design docs under docs/ stay in the working copy and are not published
// with the code, so tests that compare code against them run only where they exist.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const HAS_DOCS = existsSync(path.join(ROOT, 'docs', 'intent'));
