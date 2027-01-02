---
area: shell
status: draft
title: Extend cp/mv per-operand planOne to cover all refusal reasons so refused operands declare zero mutation intents
created: 2026-12-11
why: "121 of 188 original probe cells declared mutation intents without changing the tree. After #773, into-subtree, kind-mismatch and dangling-destination refusals still declare intents."
sources: [packages/shell/tests/cp-mv-same-entry-declared.test.ts, packages/workbench/src/workers/cp-mv-same-entry-namespace.test.ts, docs/public/compat/shell.md]
code: [packages/shell/src/commands/cp.ts, packages/shell/src/commands/mv.ts, packages/shell/src/commands/rm.ts]
---

## Destroys data today (first in acceptance)

Pre-existing on `main` (`a1adfb9df`) and unchanged on PR #773 (`t3/shell-cp-mv-same-entry`); pinned
as declared rows in `packages/shell/tests/cp-mv-same-entry-declared.test.ts` (GNU bash 5.3.9,
coreutils 9.4 as recorded in `packages/shell/fixtures/cp-mv-same-entry/linux.json`, live only where the
host's tools are those versions, `_gnu-recorded.ts`; `LC_ALL=C`, seed tree `D/f[600]="old" D/l@../g D/d[755]/ D/d/a[644]="old-a" d[750]/ d/a[644]="da" d/b[644]="db" e[755]/ f[640]="f" g[644]="g" l@f ld@d`).

### Colliding destination basenames (`will not overwrite just-created`)

GNU coreutils tracks destinations created within one invocation and refuses to overwrite a
just-created entry with a later source; rifty has no invocation-wide destination set yet, so
multi-source `mv` loses the earlier source's bytes or symlink target:

- **`mv D/f f e` (DATA LOSS)**:
  - GNU: exit `1`, stderr `mv: will not overwrite just-created 'e/f' with 'f'`, `e/f[600]="old"`, `f[640]="f"` kept.
  - Rifty (`main` and head): exit `0`, stderr `""`, `e/f[640]="f"`, `f` gone (`"old"` from `D/f` lost).
- **`mv D/l l e` (DATA LOSS)**:
  - GNU: exit `1`, stderr `mv: will not overwrite just-created 'e/l' with 'l'`, `e/l@../g`, `l@f` kept.
  - Rifty (`main` and head): exit `0`, stderr `""`, `e/l@f`, `l` gone (`D/l@../g` lost).
- **`cp D/f f e`** (sources kept; destination bytes overwritten):
  - GNU: exit `1`, stderr `cp: will not overwrite just-created 'e/f' with 'f'`, `e/f[600]="old"`.
  - Rifty (`main` and head): exit `0`, stderr `""`, `e/f[600]="f"`.
- **`cp d/a ld/a e`** (duplicate colliding destination):
  - GNU: exit `1`, stderr `cp: will not overwrite just-created 'e/a' with 'ld/a'`, `e/a[644]="da"`.
  - Rifty (`main` and head): exit `0`, stderr `""`, `e/a[644]="da"`.

## Context

Observed live during `t3/shell-cp-mv-same-entry` against `main` (`a1adfb9df`, bash 5.2.21,
coreutils 9.4, `LC_ALL=C`, bare `Shell` + `createProjectTerminalNamespace` on `/home/project` and
`/`). Precedent: PR #765 unified `packages/shell/src/commands/rm.ts` around a single per-operand
`planOne` function run both before `guardOperands` (to emit intents strictly for mutating operands)
and per operand during execution (so sequential operands see live tree state).

On `main`, **121 / 188** probed `cp`/`mv` cells left the tree unchanged yet declared mutation
intents because `cp.ts` and `mv.ts` emitted `{ kind: 'copy' | 'rename' }` for every operand with
string paths before validating it. PR `t3/shell-cp-mv-same-entry` introduced per-operand `planOne` + `guardOperands` in `cp.ts` and
`mv.ts` and moved same-entry, symlink-onto-target, `-n`, missing/dangling-source, and
directory-without-`-r` decisions into it (closing those cells plus `[/] cp -r . .` and
`[/] mv . .`), leaving the remaining refusal classes to extend the same `planOne`:

- `shell.mv.moved-cwd` (#773). With `p -> e/a`, `e/a/f=F` and `dest/`, GNU 9.4 `cd p && mv ../a f ../../dest` moves both (`dest/f=F`, exit 0). After a cross-mount copy/removal, `f` fails with ENOENT. Rifty refuses subsequent relative sources in both cases.
- Virtual Workbench root, `src/tmp/g` and `src/f`: `cp -r src/. .` exits 1 and copies neither on main bc3d91f4a and #773. The latter batch hits the protected `/tmp` mount.

### Remaining refusal classes still declaring intents (from the 121-cell probe)

1. **Directory into itself / its own subtree** (40 cells, including multi-source where the refused
   operand leaks an intent alongside the accepted one):
   - `cp -r`: `cp -r d d`, `cp -R d d`, `cp -r d d/`, `cp -r d ./d`, `cp -r d ../t/d`, `cp -r d p/d`,
     `cp -rn d d`, `cp -rp d d`, `cp -rv d d`,
     `cp -r -- d d`, `cp -r d ld`, `cp -r d/ d`, `cp -r d d/sub`, `cp -R d d/sub`,
     `cp -r d d/sub/new`, `cp -rn d d/sub`, `cp -rp d d/sub`, `cp -rv d d/sub`, `cp -r d lsub`,
     `cp -r d lsub/new`, `cp -r d/ d/sub`, `cp -r . d`, `cp -r . d/new`, `cp -r d/sub/.. d/sub`,
     `cp -r d f d/sub` (multi-source: declares intent for refused `d` alongside accepted `f`).
   - `mv`: `mv d d`, `mv d d/`, `mv d ./d`, `mv d ../t/d`, `mv d p/d`, `mv -n d d`, `mv -v d d`,
     `mv d ld`, `mv d d/sub`, `mv d d/sub/new`, `mv -n d d/sub`, `mv -v d d/sub`, `mv d lsub`,
     `mv d lsub/new`, `mv d f d/sub` (multi-source: declares intent for refused `d` alongside `f`).
2. **Kind mismatch and dangling destination**. Examples include `cp -n f dangling`,
   `cp -rn f dangling`, `cp f dangling`, a file overwriting a directory and `mv` onto
   a non-empty directory.
3. **Workbench metadata**. `cp -rp src/. .` at the virtual root copies the children
   then exits 1. The namespace forbids changing metadata on a mount ancestor.
   Pinned for both project layouts in `cp-mv-same-entry-namespace.test.ts`.
   For contents merges, a child intent can name a subsequently skipped or refused entry.

With slashed directory links, `cp -r pself/ d` and `cp -r pparent/ d` also refuse
before GNU's partial copy (`pself -> .`, `pparent -> ..`, nested jail in
`cp-mv-same-entry-declared.test.ts`). GNU names the typed operands, rifty the absolute paths.

### Declared `cp -r` into-subtree cells owned here (25 cells) & open fork

In `packages/shell/tests/cp-mv-same-entry-declared.test.ts`, the 25 `cp -r d d` / into-subtree
rows (24 single-source + `cp -r d f d/sub`) are declared here: live GNU coreutils 9.4 creates the
target directory and partially copies children in nondeterministic filesystem `readdir` order
(verified across 5 fresh tempdirs: `d/d`, `d/d/a`, `d/d/a + lf`, `d/d/a + lf + sub/x`) before
hitting its cycle error, whereas rifty refuses cleanly up front with the tree unchanged.

- **Open fork (for `ready` compilation)**: decide whether rifty formally keeps clean up-front
  refusal (deliberate permanent divergence from GNU's nondeterministic partial-copy tree, yielding
  zero intents via `planOne`) or attempts to match GNU's partial copy before cycle detection (which
  conflicts with up-front zero-intent refusal).
- Note: moving into-subtree refusal into `planOne` closes the intent leak on those 25 cells, but
  clearing their `DECLARED` entries against live GNU also depends on resolving that fork and
  `shell/cp-mv-diagnostics-name-operand` (absolute-path stderr wording).

Owner: shell. Trigger: any refused `cp`/`mv` operand under `mutationGuard` or
`createProjectTerminalNamespace`. Compat: ⚠️ `docs/public/compat/shell.md`.

Dedup (2026-12-11): searched `docs/backlog/`, `docs/adr/README.md`, and `docs/process/traps.md`
for `planOne`, `guardOperands`, `mutationGuard`, `cp-mv-per-operand`: no match (`perf/child-fs-write-publication-coalescing`
covers child write coalescing, not shell `cp`/`mv` operand planning).
