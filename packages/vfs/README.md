# @riftydev/vfs

Virtual filesystem interface + backends. Pure TypeScript, no framework deps.

## Backends

- **Memory** (`MemoryVfs`) — in-memory, for tests and dev (current).
- **OPFS** — the replica for configured storage, per-file (`OpfsVfs`) for standalone use.

## Public API

See `src/types.ts`. Importable only via `@riftydev/vfs` (the package root); internals under `src/internal/` are private.

## Symbolic links

`await vfs.symlink(target, path)` creates a new entry at an absolute path.
`await vfs.readlink(path)` returns the target verbatim, even if dangling.
An occupied name gives `EEXIST`. Reading a non-link gives `EINVAL`, a missing entry `ENOENT`.
The realm view (`asyncVfs()`) follows parent links. Raw stores report `ELINK` for those parents (ADR-0596).

The paired replica persists a link before its creation promise resolves. Its
`readlink` reads the named link's committed target. As in every call of the realm
view, parent links are followed in the live tree, which a failed write can leave
ahead. Standalone per-file OPFS rejects creation with
`NotImplementedError('opfs.files.symlink')`.

## `#!` lines

`parseInterpreterLine` / `isNodeInterpreter` / `splitEnvArguments` (`src/interpreter-line.ts`):
the one reader of an executable's first line (as Linux reads it) and of
`env -S`'s words; the shell runs a file by them. The `PATH` lookup of the interpreter is the shell's.

## Replica backend controls

Workbench/configured SDK storage uses the segment replica (ADR-0425). Its
paired async writes already enter the sync owner. Native per-file controls
`OpfsFsSync.openSync`, `refreshIndex` and `preloadContent` are unavailable in
replica mode and throw named NotImplementedError; ordinary FsSync/Node file
operations remain supported. The default standalone per-file mode retains them.

| backend control | per-file | replica |
|---|---|---|
| native prewarm / external per-file refresh | ✅ | ❌ — no external per-file substrate |
