# module-loader — CJS/ESM loading over the VFS

`createModuleLoader` (`loader.ts`): Node's resolution (`resolver*.ts`, `tsconfig-*`; what it keeps: `package-scope.ts`, `stat-cache.ts`), one module
registry (`registry.ts`, ADR-0325), CommonJS (`cjs*.ts`) and ES module jobs (`esm*.ts`), their
interop and `require(esm)` (`interop.ts`, `cjs-interop-authority.ts`),
`import.meta`, TypeScript with its types stripped (`typescript-source.ts`, `typescript-routes.ts`, ADR-0680), Node's steps under `module.registerHooks()` (`module-hooks.ts`,
`hooked-loading.ts`, ADR-0652; both in `generated/module-hooks.js`, the file the first registration reads by `hooked-loading-file.ts`), which loader takes the main program (`main-routing.ts`), and the source rewrites module code runs through: `import()`
routing, `Function`-constructor routing and the realm's `Function` (`function-*.ts`, `direct-eval-import.ts`,
`realm-function.ts`; ADR-0171, ADR-0641) and the store of `AsyncLocalStorage` across
suspensions (`async-context-rewrite.ts`; text compiled at run time: `script-rewrite.ts`; ADR-0636).

Belongs here: what decides which module a specifier names, how its source (a file or `node -e`
text, `node-eval-typescript.ts`) is compiled and evaluated, and what its code sees as module
scope. Doesn't: builtin module surfaces (→ `../builtins`), `node:vm` realms (→ `../builtins/vm`).
