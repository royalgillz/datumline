// Groundline unit, component, domain, server and API tests. A separate config
// so Vitest never loads the V1.103 vite.config.js.
//
// Three Vitest projects, as the data platform design's repository layout
// assigns them:
//   ui      tests/unit/**     jsdom, the component setup file, tokens.css as text
//   server  tests/domain/**   node: the shared domain module
//           tests/server/**   node: server modules on the memory store or a temp store
//   api     tests/api/**      node: HTTP tests against an in-process server
// Each project extends the root options below (plugins, alias, define,
// includeTaskLocation and maxWorkers).
//
// Load: ui and server run on half the logical CPUs as workers; the api project
// runs as its own group after them (sequence.groupOrder 1) on two workers, so
// the in-process API servers never compete with the jsdom files and the 5 s
// unit timeouts, and at most two API servers write their stores at once
// (data platform design, Test seams: Vitest projects).
// @spec UI-DS-BUILD-025
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const repoRoot = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(path.resolve(repoRoot, 'package.json'), 'utf8'));

export default defineConfig({
  root: repoRoot,
  plugins: [react()],
  resolve: {
    alias: { '@': path.resolve(repoRoot, 'src') },
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  test: {
    // Records each test's file line in the JSON report, so the LID coherence
    // check (bin/coherence-check.mjs) can tie results to annotated tests.
    includeTaskLocation: true,
    maxWorkers: '50%',
    projects: [
      {
        extends: true,
        test: {
          name: 'ui',
          environment: 'jsdom',
          include: ['tests/unit/**/*.test.{js,jsx}'],
          setupFiles: ['tests/unit/setup.js'],
          // Vitest replaces CSS with an empty module unless a file is listed here.
          // The design-system gallery reads tokens.css as text (?raw) to show each
          // token's declared value, so tests get the file's real content.
          css: { include: [/[\\/]src[\\/]ui[\\/]tokens\.css(\?|$)/] },
        },
      },
      {
        extends: true,
        test: {
          name: 'server',
          environment: 'node',
          include: ['tests/domain/**/*.test.{js,mjs}', 'tests/server/**/*.test.{js,mjs}'],
        },
      },
      {
        extends: true,
        test: {
          name: 'api',
          environment: 'node',
          include: ['tests/api/**/*.test.{js,mjs}'],
          sequence: { groupOrder: 1 },
          maxWorkers: 2,
          // Each API test starts an in-process server on an ephemeral port.
          testTimeout: 20000,
          hookTimeout: 20000,
        },
      },
    ],
  },
});
