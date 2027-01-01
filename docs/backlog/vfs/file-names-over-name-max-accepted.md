---
area: vfs
status: draft
title: rifty's FS accepts file names and link targets Node refuses with ENAMETOOLONG
created: 2026-11-22
why: a Node program that hits NAME_MAX gets ENAMETOOLONG; in rifty the same call succeeds, and a name over 16 383 code units also cannot be snapshotted (ADR-0567)
user_story: As a developer running Node code in rifty, I want a too-long file name to fail with ENAMETOOLONG as in Node, but today rifty creates it
sources: [ADR-0567, docs/public/compat/isolate-host.md, docs/backlog/runtime-js/reference/fs-open-for-write-read-only-mount/run.ts]
code: [packages/vfs/src/memory-backend.ts, packages/vfs/src/links.ts, packages/runtime-js/src/builtins/fs.ts]
---

## Context

Found in the Final+GREEN review of PR #418 (goal `isolate-host-fs-snapshot`).
No match in `docs/backlog`, `docs/process/traps.md` or ADR §Declined concepts
(`grep -rli 'ENAMETOOLONG\|NAME_MAX'`: none; no `ENAMETOOLONG` in
`packages/vfs/src` or `runtime-js` fs builtins).

Probe 2026-11-22, `fs.writeFileSync(dir + '/' + name, '')`:

| name | Node v24.16.0, darwin-arm64, APFS | rifty guest (isolate-guest bundle @ 62a73512e) |
|---|---|---|
| 255 × `a` | ok | ok |
| 256 × `a` | `ENAMETOOLONG` | ok |
| 86 × `€` (258 UTF-8 bytes) | ok | ok |
| 255 × `€` (765 UTF-8 bytes) | ok | — |
| 256 × `€` | `ENAMETOOLONG` | — |
| 128 × `𝄞` (256 UTF-16 units, 128 code points) | `ENAMETOOLONG` | — |
| 16 384 × `a` | `ENAMETOOLONG` | ok |

On APFS the measured limit is 255 UTF-16 code units (not bytes, not code
points).

Linux, 2026-12-29 (review of PR #2102; the probe in `sources`, live Node v24.16.0 against rifty by the
parity-runner; main `217fc4b7b5` the same): the limit is 255 UTF-8 bytes.

| name | Node v24.16.0, Linux: `openSync(name, 'w')`, `mkdirSync`, `statSync` of a missing one | rifty |
|---|---|---|
| 255 × `a`; 85 × `€` (255 bytes); 63 × `𝄞` (252 bytes) | ok, ok, `ENOENT` | the same |
| 256 × `a`; 300 × `a`; 86 × `€` (258 bytes); 64 × `𝄞` (256 bytes) | `ENAMETOOLONG` for each | ok, ok, `ENOENT` |

A path of 4097 bytes, `statSync`: Node `ENAMETOOLONG`, rifty `ENOENT`; of 4095 both `ENOENT`.

Open fork for whoever picks this up: the reference platform (Linux or APFS), and so the unit (UTF-8 bytes or UTF-16 units).

Link: ADR-0567 caps snapshot names at 16 383 code units (V8 hashes longer
strings by length alone); a guest run that creates a longer name cannot save
its state. Once rifty refuses names over NAME_MAX, that cap is unreachable for
an honest tree and I1 (ADR-0567 «Goal invariants») holds for every name again.

### Link targets over PATH_MAX (PR #911 review R6, 2026-12-18)

`symlinkSync(target, 'l')`, target `a/a/…`: Node v24.16.0 (Linux, WSL2) creates 4094 bytes and
refuses 4096 and 200 000 with `ENAMETOOLONG`; rifty (`linkView(MemoryFsSync)` @ e281c3b17) creates
all. A 2 000 000-byte target then breaks the link walk: `realpathSync('/w/l/..')` throws `RangeError:
Maximum call stack size exceeded` (`links.ts` `pending.push(...names.reverse())`), not a `VfsError`
— reached from the shell through an inherited `PWD` (`safeRealpath`). Probes:
`/home/user/rifty-npm-pnpm-research/shell-scripts/review-r6/probe-longlink.mvQt/{node,rifty}.log`.
Dedup: `ENAMETOOLONG`/`PATH_MAX` in backlog, traps, ADR §Declined: this item only.

Owner: vfs; trigger: a Node program that relies on `ENAMETOOLONG`, or the snapshot name cap biting a real guest.

## Challenge

challenge: none — factual capture, no direction proposed
