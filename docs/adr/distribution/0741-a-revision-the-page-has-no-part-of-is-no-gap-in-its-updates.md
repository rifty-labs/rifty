# ADR 0741: A revision the page has no part of is no gap in its updates

Status: Accepted (manager's decision, by the user's delegation)
Date: 2026-12

> TL;DR: ADR-0611 sent the page the whole tree after any revision between two admitted changes, a write outside the project too.
> pnpm writes its store in the home directory and `app/node_modules` in turns: each second write sent every file of the project.
> Such a revision counts for nothing now; one the page may miss still brings the whole tree.

## Context

`pnpm install` of the Vue repository in `app/` of a COI Workbench, cold, ephemeral storage (`@pnpm/wasm` 12.29.0,
2026-12-29, one run): NUMBERS

The pass that decides to send nothing (ADR-0599) had already told that those revisions change nothing the page has.
ADR-0611 still wanted the change to begin at the page's own revision.

## Decision

Supersedes ADR-0611's «the guard must start at the page revision and cover every subsequent revision».

1. One pass over the journal's records tells which the page sees. An update is right where all of those are the
   admitted change's own. It is made of them; the others are passed over, read by the owner before the change or not.
2. The full tree stays where nothing vouches: a recovered change, whose revisions the page is not told of, until the next full
   frame; a change whose recording failed, behind the next one; an install claim; uncertain reach; a reset, which a move
   over the project's border is; the excluded directory itself created, moved or removed.
3. A `file-update`, as `dir-versions` already, may be more than one revision on. `fromTreeRevision` still has to be the page's own: a lost
   frame ends the session.

What the page sees and when is as before: one state for each change it sees, before that change's reply.

## Consequences

- RESULT
- Rejected: one frame for several changes. The page would see a write later than the program's reply.
- A project with `node_modules` at its root was not concerned: ROOT
- Left: a removal or a move inside an excluded directory at the root still sends the full tree (`dir-versions` has no
  ancestor to name there).
- Proof: `workbench-project-vfs.test.ts`: the page's tree equals full collection after each of 400 random changes with hidden
  writes between them, moves over the border and `node_modules` made and removed.
