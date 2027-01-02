---
area: npm-client
status: draft
title: A guest mkdir of the project's top-level node_modules stops the next node from starting
created: 2026-12-10
why: A guest that creates the project's node_modules itself (tar.x, a package manager run as a guest) leaves the next `node` refusing to start; real Node sees a plain directory.
user_story: As a user running a real package manager as a guest program, I want `node` to start after it creates node_modules, but today the next `node` exits 1 with "package tree readiness is not published".
sources: [issue #674 (comment 2026-12-10, PR #761), /home/user/rifty-npm-pnpm-research/owner-reaction-runs/probe-mkdir-node-modules/]
code: [packages/workbench/src/glue/package-mutation-executor.ts, packages/workbench/src/workers/package-acquisition-authority.ts]
---

## Context

Found while building PR #761's browser spec; reproduced in its cross-review (2026-12-10). Pre-existing.

Repro (browser-unit, COI Workbench, `hidden-empty`, ephemeral; probe spec kept beside the logs):

```
$ node -e "console.log('before', require('fs').existsSync('node_modules'))"
before false                                                        (exit 0)
$ node -e "require('fs').mkdirSync('node_modules/x', { recursive: true }); console.log('mkdir done')"
mkdir done                                                          (exit 0)
$ node -e "console.log('after')"
node: package tree readiness is not published for /.rifty/workbench/v2/projects/scratch/tree   (exit 1)
```

Same output on main `cb4ed944b` (`main-cb4ed944b.log`) and PR #761 head `fc28c4fad` (`head-fc28c4fad.log`).
Real Node: prints `after`.

Mechanism (read, not traced): `packageMutationImpactForPath` classifies a write at `<root>/node_modules`
itself as `'tree'`, which revokes package-tree readiness; the throw is in
`package-acquisition-authority.ts`. Its code comment names destroying/moving the tree or an ancestor
(ADR-0261: ancestor delete/reset revokes claims; ADR-0307: writes strictly inside the tree neither demote
nor revoke), but it also fires on *creating* an absent tree. Readiness publication: ADR-0309.

Inferred, not probed: `tar.x` into a fresh `node_modules` and npm/pnpm/yarn run as guests hit the same
refusal. `owner-reaction-scope.spec.ts` (PR #761) runs the rifty `npm install` first to avoid it.

### Over an existing tree

`refused-rename-onto-tree-drops-record.md` has the calls at a `node_modules` that is there, who makes them, and three attempts at it.
Traced 2026-12-28 in a project that is a directory of the Workbench's: npm 11.21.3's `npm install` with nothing to do starts with `mkdir -p`
of the project, and the record is gone after it (`recordInCoi` in `tests/browser-unit/npm-two-installers.spec.ts`); at the
Workbench's own project, `/home/project`, it stays. Same-byte writes of `package.json`, `package-lock.json`, `.package-lock.json` keep
it. no-COI keeps the record through the rows of that spec, npm's no-op install included (guest `mkdir`/`utimes` alone not probed there): guest writes are
not classified there (only `install-claim-fs.ts` recursive rm / rename revoke). Evidence:
`/home/user/rifty-npm-pnpm-research/stamp-removal-2026-12-28/`.

## Question

- What should readiness be after a guest (not the installer) creates an absent `node_modules`? No
  decision recorded for creation; replace/delete is ADR-0261's. Context: §Declined concepts "Pending-ready
  session" (readiness stays binary at the stamp).
- What restores readiness after the refusal (a rifty `npm install`, project reopen, the saved-workspace
  branch in `package-acquisition-authority.ts`)? Not probed.
- Does a `node` spawned by the guest itself after the mkdir (e.g. a postinstall) meet the same refusal?
  Not probed.

## Challenge

challenge: none yet — factual capture.
