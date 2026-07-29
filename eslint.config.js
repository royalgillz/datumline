// ESLint flat configuration (data-platform design: Shared Domain Module,
// purity rules; DATA-DOMAIN-010). The block for src/domain enforces the
// shared domain module's purity rules as errors, beside the Node import test
// in tests/domain/purity.test.js:
//   - no UI framework, no Node built-in and no `@/` alias import
//     (DATA-DOMAIN-002, DATA-DOMAIN-007);
//   - no browser or process globals: window, document, fetch, storage,
//     process (DATA-DOMAIN-002);
//   - no reading of the current time or of randomness: an argument-less
//     `new Date()`, `Date.now()` and `Math.random()` (DATA-DOMAIN-003); a
//     function receives the current time as its argument instead
//     (DATA-DOMAIN-004).
// The file imports nothing, so it loads without the ESLint package; running
// the linter itself needs the `eslint` development dependency.
// @spec DATA-DOMAIN-010

const DOMAIN_RESTRICTED_IMPORTS = {
  paths: [
    { name: 'react', message: 'The shared domain module never imports React (DATA-DOMAIN-002).' },
    { name: 'react-dom', message: 'The shared domain module never imports React (DATA-DOMAIN-002).' },
    { name: 'fs', message: 'The shared domain module never imports Node built-ins such as fs (DATA-DOMAIN-002).' },
    { name: 'path', message: 'The shared domain module never imports Node built-ins (DATA-DOMAIN-002).' },
    { name: 'crypto', message: 'The shared domain module never imports Node built-ins (DATA-DOMAIN-002).' },
  ],
  patterns: [
    { group: ['react/*', 'react-dom/*'], message: 'The shared domain module never imports React (DATA-DOMAIN-002).' },
    { group: ['node:*'], message: 'The shared domain module never imports Node built-ins such as node:fs (DATA-DOMAIN-002).' },
    { group: ['@/*', '@/**'], message: 'Use a relative specifier ending in .js, never the @/ alias (DATA-DOMAIN-007).' },
  ],
};

const DOMAIN_RESTRICTED_GLOBALS = [
  { name: 'window', message: 'The shared domain module never touches window (DATA-DOMAIN-002).' },
  { name: 'document', message: 'The shared domain module never touches document (DATA-DOMAIN-002).' },
  { name: 'fetch', message: 'The shared domain module never calls fetch (DATA-DOMAIN-002).' },
  { name: 'localStorage', message: 'The shared domain module never touches storage (DATA-DOMAIN-002).' },
  { name: 'sessionStorage', message: 'The shared domain module never touches storage (DATA-DOMAIN-002).' },
  { name: 'process', message: 'The shared domain module never reads process or process.env (DATA-DOMAIN-002).' },
];

const DOMAIN_RESTRICTED_SYNTAX = [
  {
    selector: "NewExpression[callee.name='Date'][arguments.length=0]",
    message: 'An argument-less new Date() reads the current time; take now as an argument (DATA-DOMAIN-003).',
  },
  {
    selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']",
    message: 'Date.now() reads the current time; take now as an argument (DATA-DOMAIN-003).',
  },
  {
    selector: "CallExpression[callee.object.name='Math'][callee.property.name='random']",
    message: 'Math.random() is not deterministic; take randomness as an argument (DATA-DOMAIN-003).',
  },
];

const DOMAIN_RESTRICTED_PROPERTIES = [
  { object: 'process', property: 'env', message: 'The shared domain module never reads process.env (DATA-DOMAIN-002).' },
  { object: 'Date', property: 'now', message: 'Date.now() reads the current time; take now as an argument (DATA-DOMAIN-003).' },
  { object: 'Math', property: 'random', message: 'Math.random() is not deterministic (DATA-DOMAIN-003).' },
];

export default [
  {
    files: ['src/domain/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    rules: {
      'no-restricted-imports': ['error', DOMAIN_RESTRICTED_IMPORTS],
      'no-restricted-globals': ['error', ...DOMAIN_RESTRICTED_GLOBALS],
      'no-restricted-syntax': ['error', ...DOMAIN_RESTRICTED_SYNTAX],
      'no-restricted-properties': ['error', ...DOMAIN_RESTRICTED_PROPERTIES],
    },
  },
];
