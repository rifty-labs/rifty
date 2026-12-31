# vm — `node:vm`

`index.ts` is the surface, a dispatcher over two engines (`engine-name.ts`, `engine-config.ts`, `types.ts`):

- `host` (ADR-0654, ADR-0640): context scripts rewritten to run in this realm's V8 over a scope proxy —
  `scope-*.ts`, `context-*.ts`, `source-edits.ts`, `acorn-parse.ts`; shipped as `generated/vm-engine.js`
  (`scope-engine-file.ts`, `engine-from-file.ts`, `pnpm vm-engine:generate`).
- QuickJS (`quickjs-*.ts`, `membrane*.ts`, `context-lifetime.ts`, `proxy-identity.ts`; API notes `QUICKJS_API.md`).

Shared by both: `compileFunction` (`compile-function.ts`), `import()` (`import-callback.ts`), script offsets and frames
(`script-offsets.ts`, `own-source-url.ts`, `callsite-projection.ts`; ADR-0450), the realm's globals
(`realm-snapshot.ts`), the bundle's module (`group.ts`).

Belongs here: what `node:vm` does and the engines it runs on. Doesn't: rewrites of module code (→
`../../module-loader`), helpers other builtins share (→ `../../internal`).
