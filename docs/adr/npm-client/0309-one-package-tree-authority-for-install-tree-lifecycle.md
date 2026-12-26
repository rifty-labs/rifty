# ADR 0309: One package-tree authority for install-tree lifecycle

Status: Accepted
Date: 2026-07

> TL;DR: package FIFO, install-claim commit protocol, readiness publication,
> and child reservation consolidate into one deep package-tree authority with a
> small operation interface; with ADR-0307 in force it owns NO tree-epoch
> surveillance, and shallow pass-through fragments do not survive it.

## Context

The #160 quarry split installed-tree lifecycle across owners: claim epoch in
the install-stamp authority, tree facts/epoch in Workbench readiness
publication, admission rereads in child bootstrap, plus callback-shaped
fragments (`PackageRuntimeAssetPort`, duplicate readiness unions,
sequence/token compensators). The split produced the series' one confirmed
correctness blocker: nested-cwd `npm install` desynchronized a global
package-tree epoch in the production owner composition while the pinned test
exercised a bare authority. fault-classes §Class-kill names this exact
design-stop: more than two coordination mechanisms guarding one key means the
invariant has no owner.

Quarry ADR-0249/0304 (store + attested tree facts with epoch/readiness split)
never merged; ADR-0307 re-scoped the trust oracle so most tree-epoch
surveillance has no reason to exist.

## Decision

- One package-tree authority owns the complete installed-tree transition per
  root: package FIFO, the ADR-0261/0307 claim commit protocol
  (demote → mutate → flush → promote), readiness publication, and child
  reservation across readiness → synchronous spawn → supervision. A local
  timeout must not release a reservation without commit or confirmed
  terminate/exit/port death.
- It exposes a small operation interface; consumers (installer, snapshot
  restore, manifest edit, reset, bootstrap, adapter admission) call operations,
  never observe internal state. Callback and pass-through fragments
  (`PackageRuntimeAssetPort`-shaped facades) are absorbed, not kept as shallow
  modules.
- No tree-epoch surveillance: with ADR-0307, epochs exist only inside the claim
  commit protocol as promoter fences. Whether facts are per install root or
  composed by ancestry is decided by the authority slice's Contract+RED against
  the PRODUCTION owner composition — covering `cd sub && npm install` with
  exact Node package-tree ancestry, trusted/snapshot/fresh/post-failure paths,
  mutation during readiness, close during install, reservation commit/abort,
  confirmed child termination, and the bare-authority vs production-owner
  sibling sweep (the class the quarry blocker exposed). Moving the quarry's
  single active-project epoch without this observable contract is not a fix.
- Retained unchanged: storage trust chain (receipt/pointer decode, acknowledged
  write + read-back, SHA of actual bytes read from storage), the origin-wide
  Workbench Web Lock (no CAS reopening), and ADR-0261 reserved-claim ingress.

## Consequences

- (+) Kills the nested-cwd global-epoch failure class structurally instead of
  point-fixing it.
- (+) The reliability deletion pass gets its owner: read deadlines, replay
  ledgers, double SHA framing, post-ensure rereads, and split-ownership
  compensators are deleted or absorbed once the Contract+RED proves them
  unreachable or redundant.
- (−) The authority slice must replace implementations BEHIND the frozen
  manager↔authority interface contract from the registry-core slice, keeping
  that slice's contract tests green unedited.
- Follow-up: the authority slice carries the fault matrix rows for
  tier `production` × MessagePort/Storage boundary models (no invented
  replay/duplicate faults on live ports).

## Corrections (active)

2026-12-11 — ADR-0602 amends the readiness-publication clause for child admission: `reserveChildAdmission` never refuses a launch for an absent/untrusted install stamp or unknown root (`/tmp`), while retaining package FIFO serialization and requiring a trusted install claim + validated traced lockfile to attach shadow `runtimeBindings`.

2026-12-24 — a terminal or program `npm install`/`uninstall` no longer holds the package FIFO from start to end (a synchronous write behind it froze the program: timers, HTTP answers). As beside npm, others go on through one window per install (`workers/install-window.ts`):
- **install** (download, unpack, placing): passes what stays out of the root's `package.json`, `package-lock.json` and `node_modules` (a parent directory counts; a copy only by its target), and a process start, over the plan of the tree before. A write that touches them waits for the end, as before; so do another install, reset, Save and project switch. Reads never wait. Links are not traced: what one reaches may change meanwhile. A write with a link on its way waits, and so does a copy onto a directory that is there, which may hold some, and a `mv` between the project and `/tmp` or `/home/rifty` (`crossMount`: the queue sees its project side alone); when one of the three, or a parent, is a link, every write waits. The review found a way around each finer rule (a chain, a link inside a copy's target).
- **scripts**: everything passes, as before (what a script asks for must).
- **saving** (the tree stands, its claim is promoted once on the disk): the same writes; a process start waits for the mark, as before.

The window goes over from part to part once what passed before has ended: order holds. What it leaves waiting is not counted by the project's publication barrier (`waits`): one save of `package.json` would else stop every writer. An open (`ensure`) has no window: what starts with a project waits for its packages.

Rejected: tree writes passing during the download, as beside npm. The review found data lost three ways: `npm ci` removed what was written to `node_modules` meanwhile; a lock written meanwhile left the tree of the old one trusted; the rollback of a failed install edited the `package.json` of a project begun at the same path. Each needs a check of its own at the end of the download; one rule needs none. Price: a program that writes to `node_modules/.vite` or `.cache` stands still until the install ends.

While it places, the installer gives the thread up about every 10 ms, or 100 ms while the owner runs no process (each turn costs: the page is told of the files so far). Until the packages' scripts OPFS gets what it wrote in one batch, as when it held the thread (`holdSaving`): a closed tab rarely leaves half a tree. A flush or fence meanwhile, or asked for just before, saves what is there first. The end of any terminal command is a flush (ADR-0643 §6): one that ends beside the placing saves the part placed so far. What other programs write meanwhile is held with it: without `fsync` a tab closed before the scripts loses it. That batch is copied in one go (one moment of the tree), encoded in turns.

2026-12-26 — note 2026-12-24 «What other programs write meanwhile is held with it: without `fsync` a tab closed before the scripts loses it»: a program's `fsync` is no barrier any more (ADR-0682). It lifts the hold for the ops before it, which go, with the part of the tree placed so far, in the next spaced batch: one batch interval after the previous admission, plus the commits it queues behind. Without `fsync`, as before.

2026-12-26 — the install window ends before the lock is written, not with the installer (#1609): a Source Control read passes the window, and one between the lock and the starter commit's amend named `package-lock.json` as the user's change. From the lock to the amend everything waits, and no window tells the publication barrier (`waits`): a read behind a writer then stops the others until the amend.
