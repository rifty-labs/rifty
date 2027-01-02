# ADR 0635: A project opens without its packages, and the user restores them

Status: Accepted
Date: 2026-12

## Context

Core SDK `openProject` installed on a missing or outdated install stamp and rejected when that
install failed. A catalog change invalidates every older traced lock (ADR-0543, no migration), so
after an upgrade a Vite project saved by 0.12.0 rejected with "delete package-lock.json", inside a
project the user could not open. An unreachable registry, a range nothing satisfies or a
hand-edited manifest did the same. Files are not packages: ADR-0415 already says so for the
companion's saved projects.

## Decision

- A failed package restore never rejects a core `openProject`, fresh or saved: the same call must
  not reject once and resolve the next time. Failures to read or write the project's own files
  still reject.
- An open writes and deletes no file of the user: not `package.json`, not `package-lock.json`, not
  what they link to. Its own are `node_modules` and the install claim. One exception: an install that
  completes writes its lock, as `npm install` does. If `package.json` or `package-lock.json` is a
  symbolic link, the open installs nothing, wherever the link goes: judging each target lost files
  twice in review. Checked as a class (manifest × lock × condition), not per case.
- A failed restore also leaves the old `node_modules`. The claim is demoted, so nothing reports a
  completed install, no runtime bindings attach (ADR-0602) and the next open tries again.
- The cause is `workbench.health`: `degraded`, scope `packages`, `recovery: 'none'`, text that ends
  in a terminal command. It clears when storage keeps an npm install, lock included, or the project closes.
  `project.run()` runs `npm install` before the dev server in the same terminal, so a host that
  never reads health shows the cause too.
- An old `node_modules` is replaced at the installer's `beforeLink`: everything resolved, fetched
  and checked, only writes left. An install that fails before that, at open or in the terminal,
  leaves the old tree. Before, both removed it first.
  Replaced are the packages, `.bin` and npm's record. Other dot entries (`.cache`, `.prisma`) stay, as
  npm leaves them; the tree of another project at this root goes whole.
- Storage that runs out during those writes: the packages work in this session, the disk may hold
  neither tree, the claim stays pending. The open says so in the same `health` issue; the next open
  or `npm install` with space restores them. Keeping the old tree for a rollback would need room for
  both, on a full disk.
- A readable manifest without packages is an ordinary install of an empty tree. A replaced
  tree has no say in who owns a shared command (ADR-0633): it goes where a clean install puts it.
- An open does not guess about files npm would read as absent: a `package-lock.json` that is not
  JSON, or a missing or empty `package.json`, is a restore failure. `npm install` typed by the user keeps
  npm's reading (ADR-0023).
- A saved `package.json` the session config cannot use (not JSON, not UTF-8, `"x": ""`) no longer
  hides the project: the definition's own configures the session. What is installed is the file on
  disk, and an open never writes it.

## Alternatives

- Re-resolve at open when the lock is stale. It replaces a file the user may have committed and may
  change versions, on an action that asked for neither; without a registry it still needs all of
  the above. One command does it, in the terminal, on request.
- Upgrade the old trace: ADR-0543 declined it.
- Resolve with a separate result field instead of health: a second channel for what the health
  snapshot is for.

## Consequences

- Not covered: a registry that is alive but slow can outlast the owner's silence budget (ADR-0360,
  `ownerOperationSilenceTimeoutMs`); that open still rejects
  (`docs/backlog/playground/core-open-slow-registry-owner-deadline.md`).
- A host that treated a rejected `openProject` as "packages failed" now reads `health`.
- `mode: 'snapshot-only'` core opens follow the same rule: open, no request, a named cause.
- The companion's opens are unchanged. A saved snapshot project opens on its files alone
  (ADR-0415); a from-scratch one installs visibly at `run()`, where the cause already shows.
- Evidence: `tests/browser-unit/saved-by-0.12.0.spec.ts` (published 0.12.0 → this tree, Vite 8.0.16
  and 7.3.6); every failure kind: `owner-package-restore-failure.fault.test.ts`.

## Corrections (active)

2027-01-02 — owner's decision of 2027-01-02, verbatim: «мне кажется эта штука по истории проекта всплывает раз в десятый. Я не понимаю откуда взялось вот это "нужно все перепроверить чтобы точно ничего не сломалось" это же гарантия выше обычной системы. Если я закрою терминал с npm install на реальной машине там будет непонятно что в итоге (вроде бы). Такое допустимо только на уровне проектов и только как опция аля "я открываю этот проект и хочу чтобы точно зависимости проверились" но я бы не делал.» An open leaves a `node_modules` that holds
anything but rifty's install record and the definition's own files, unedited, as it is, as on a machine: it installs nothing, asks no registry, says
nothing, touches no claim; the user installs (`npm install`). It installs only where there is no `node_modules`, or
an empty one. Over such a standing tree no longer true: Context «installed on a missing or outdated install stamp»
(on a missing or empty `node_modules`); «A failed restore also leaves the old `node_modules`. The claim is demoted,
… and the next open tries again» (no restore is tried); «An old `node_modules` is replaced at the installer's
`beforeLink` … at open» and «the tree of another project at this root goes whole» (at open); «the next open or
`npm install` with space restores them» (`npm install` does). A changed `package.json` installs nothing at the
next open; a package it names and the tree lacks is `MODULE_NOT_FOUND`, `healthy`; after an upgrade of rifty no
`degraded` notice names the command; an install cut off, or one of the open itself that
failed after its first write, stays as it was left, as on Node, until `npm install`; a `mode: 'snapshot-only'` open
names no cause («open, no request, a named cause»).
Where there is no tree every clause stands. `installOnRun` (a project not
yet saved) installs at `project.run()` as before. Evidence: `tests/browser-unit/open-keeps-existing-tree.spec.ts`,
`tests/browser-unit/pnpm-tree-kept-at-open.spec.ts`, `tests/browser-unit/npm-cut-kept-at-open.spec.ts`,
`tests/browser-unit/saved-by-0.12.0.spec.ts`, `owner-package-restore-failure.fault.test.ts` (every row over the
old tree and with none).
