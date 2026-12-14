/**
 * Architecture rules (CLAUDE.md §4): API modules talk only through their public index.ts,
 * packages never depend on apps, and browser code never pulls in server-only code.
 * Run with `pnpm lint:deps` (also in CI).
 */
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'api-module-public-api-only',
      comment:
        "An API module may use another module only through that module's index.ts (its exported services and types).",
      severity: 'error',
      from: { path: '^apps/api/src/modules/([^/]+)/' },
      to: {
        path: '^apps/api/src/modules/([^/]+)/.+',
        pathNot: ['^apps/api/src/modules/$1/', '^apps/api/src/modules/[^/]+/index\\.ts$'],
      },
    },
    {
      name: 'api-shared-code-not-into-modules',
      comment: 'common/ and infra/ are shared plumbing and must not depend on feature modules.',
      severity: 'error',
      from: { path: '^apps/api/src/(common|infra)/' },
      to: { path: '^apps/api/src/modules/' },
    },
    {
      name: 'packages-not-into-apps',
      severity: 'error',
      from: { path: '^packages/' },
      to: { path: '^apps/' },
    },
    {
      name: 'apps-not-into-other-apps',
      severity: 'error',
      from: { path: '^apps/([^/]+)/' },
      to: { path: '^apps/', pathNot: '^apps/$1/' },
    },
    {
      name: 'browser-code-not-into-server-code',
      comment: 'Components and lib/csp run in the browser; secrets and tokens live in lib/server.',
      severity: 'error',
      from: { path: '^apps/web/(components|lib/csp)' },
      to: { path: '^apps/web/lib/server/' },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(^|/)(dist|\\.next|node_modules|coverage|test-results)/' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.depcruise.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      extensions: ['.ts', '.tsx', '.js', '.mjs'],
    },
  },
};
