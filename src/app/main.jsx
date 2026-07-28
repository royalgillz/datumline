// Groundline bundle entry: the self-hosted Inter Variable font, the compiled
// stylesheet (Tailwind, tokens, base layer), and the App mounted into #root.
// @spec UI-DS-BUILD-017, UI-DS-BUILD-011, UI-DS-STYLE-001
import '@fontsource-variable/inter';
import '../ui/index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.jsx';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
