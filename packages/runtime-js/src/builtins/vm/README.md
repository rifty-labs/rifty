# builtins/vm — `node:vm`, its two engines

`index.ts` is the module a program gets; `types.ts` is what it asks of an engine, `engine-name.ts` and
`engine-config.ts` say which one runs a context.

- **`host`** (ADR-0654, the default): `scope-engine.ts` and all it imports from here (`context-*.ts`, `scope-*.ts`,
  `source-edits.ts`, `compile-function.ts`, `import-callback.ts`, `module*.ts`: `vm.Module`, ADR-0735). They are one
  generated file, `generated/vm-engine.js`, read at first use (`scope-engine-file.ts`): `pnpm vm-engine:generate`
  after a change to any of them.
- **`quickjs`** (ADR-0142): `quickjs-*.ts`, `membrane*.ts`, `context-lifetime.ts`; its API notes are in `QUICKJS_API.md`.
- Places in the program's own text, for scripts without a context: `script-offsets.ts`, `own-source-url.ts`,
  `callsite-projection.ts`.

Belongs here: what only `node:vm` runs. Doesn't: rewrites that program modules use too (→ `../../module-loader`), the
stack hook (→ `../../internal/error-stack-hook.ts`).
