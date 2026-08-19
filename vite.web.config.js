// Groundline client Vite configuration (build slice 1 onward).
// The only Vite configuration since the switch; `npm run dev` and `npm run build:app` use it.
// @spec UI-DS-BUILD-018, UI-DS-BUILD-019, UI-DS-BUILD-021, UI-DS-BUILD-022, UI-DS-THEME-004, DATA-BUILD-025, DATA-BUILD-002, UI-DS-BUILD-014
import { readFileSync, existsSync } from 'node:fs';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const repoRoot = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(repoRoot, 'src');
const themeModule = path.resolve(srcDir, 'ui/theme.js');
const pkg = JSON.parse(readFileSync(path.resolve(repoRoot, 'package.json'), 'utf8'));

// The ports from the shell environment (not .env): GL_WEB_PORT for Vite, GL_PORT for the API the
// proxy targets, the variable the server listens on, so one environment moves both halves of
// `npm run dev` (data-platform design, Two apps side by side). Off 5174 the dependency cache gets its
// own folder, so a scratch run never rewrites the cache of a run on 5174.
// @spec DATA-BUILD-028
const webPort = Number(process.env.GL_WEB_PORT || 5174);
const apiPort = Number(process.env.GL_PORT || 3101);

// Reads the build-time constant DARK_THEME_ENABLED from src/ui/theme.js.
// The file is read as text (not imported) so the config never depends on
// how theme.js resolves its own imports. Fails closed: a missing file or a
// declaration that is not literally `true` keeps the gate closed.
function readDarkThemeGate() {
  if (!existsSync(themeModule)) return 'closed';
  const source = readFileSync(themeModule, 'utf8');
  const match = source.match(/export\s+const\s+DARK_THEME_ENABLED\s*=\s*(true|false)\s*;?/);
  return match && match[1] === 'true' ? 'open' : 'closed';
}

// Writes the gate into <html> as data-dark-theme-gate="open" | "closed",
// replacing any value already present in web/index.html.
function darkThemeGateHtml() {
  return {
    name: 'groundline-dark-theme-gate',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        const gate = readDarkThemeGate();
        return html.replace(/<html\b([^>]*)>/i, (_tag, attrs) => {
          const rest = attrs.replace(/\s+data-dark-theme-gate\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i, '');
          return `<html${rest} data-dark-theme-gate="${gate}">`;
        });
      },
    },
  };
}

// The HTML entry lives in web/ (the Vite root) while the client code lives
// in src/ at the repository root. Root-absolute "/src/..." requests from the
// HTML entry resolve to the repository src/ folder, in dev and in build.
function repoSrcEntry() {
  return {
    name: 'groundline-repo-src-entry',
    enforce: 'pre',
    resolveId(id) {
      if (id.startsWith('/src/')) {
        const file = path.resolve(repoRoot, id.slice(1).split('?')[0]);
        if (existsSync(file)) return file;
      }
      return null;
    },
  };
}

export default defineConfig({
  root: path.resolve(repoRoot, 'web'),
  publicDir: path.resolve(repoRoot, 'web/public'),
  // Own dependency cache folder, kept from the build-alongside period so the
  // optimized deps of existing checkouts stay valid.
  cacheDir: path.resolve(repoRoot, webPort === 5174 ? 'node_modules/.vite-web' : `node_modules/.vite-web-${webPort}`),
  plugins: [repoSrcEntry(), react(), tailwindcss(), darkThemeGateHtml()],
  resolve: {
    alias: { '@': srcDir },
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  server: {
    port: webPort,
    strictPort: true,
    proxy: {
      // A keep-alive agent: without one Vite's proxy asks the API server to
      // close every connection after its response, and on the development
      // machine a server-closed connection can lose the tail of a response
      // over 64 KB (data-platform design, Two apps side by side; Test seams).
      // An idle connection closes after 4 s, before the API server's 5 s
      // keep-alive timeout, so no request is sent on a closing connection.
      // @spec DATA-BUILD-026
      '/api': { target: `http://127.0.0.1:${apiPort}`, agent: new http.Agent({ keepAlive: true, timeout: 4000 }) },
    },
  },
  preview: {
    port: 5174,
    strictPort: true,
  },
  build: {
    outDir: path.resolve(repoRoot, 'dist-web'),
    emptyOutDir: true,
  },
});
