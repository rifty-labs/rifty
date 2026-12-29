# `builtins/vm`

`node:vm`, and what reads a program's text as V8 does.

- The module and its dispatcher (`index.ts`, `group.ts`, `engine-*.ts`, `types.ts`): what `require('node:vm')` gives, which engine runs a context.
- The `host` engine (`scope-*.ts`, `context-*.ts`, `compile-function.ts`, `realm-snapshot.ts` …): this realm's V8 over rewritten text. Built into one file, `generated/vm-engine.js`, read on first use (ADR-0640); `scope-engine-file.ts` is the part every bundle carries.
- The QuickJS engine (`quickjs-*.ts`, `membrane*.ts`).
- `source-syntax.ts`: the words and the place of a syntax error, for `vm`, the module loader, `-e` and `node --check`. In the same file, since only a broken text needs it.

Not here: how a module's text is found, transformed and linked (`module-loader/`); how an error is printed (`builtins/fatal-*.ts`). Nothing here runs a text to learn whether it is right.
