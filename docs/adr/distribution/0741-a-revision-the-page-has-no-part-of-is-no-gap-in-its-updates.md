# ADR 0741: A revision the page has no part of is no gap in its updates

Status: Accepted (manager's decision, by the user's delegation)
Date: 2026-12

> TL;DR: ADR-0611 sent the page the whole tree after any revision between two admitted changes, a write outside the project too.
> pnpm writes its store in the home directory and `app/node_modules` in turns: such a write sent every file of the project.
> Such a revision counts for nothing now; one the page may miss still brings the whole tree.

## Context

`pnpm install` of the Vue repository in `app/` of a COI Workbench, cold, ephemeral storage (`@pnpm/wasm` 12.29.0,
2026-12-29, one run on a loaded machine) took 585 s, 229 s of them in 87,721 publications. 27,511 of those sent all 813
entries of the project, 22.4 million in all: a write to the store had come before the change.

The pass that decides to send nothing (ADR-0599) had already told that those revisions change nothing the page has.
ADR-0611 still wanted the change to begin at the page's own revision.

## Decision

Supersedes ADR-0611's «the guard must start at the page revision and cover every subsequent revision».

1. One pass over the journal's records tells which the page sees. An update is right where all of those are the
   admitted change's own. It is made of them; the others are passed over, read by the owner before the change or not.
2. The full tree stays where nothing vouches: a recovered change, whose revisions the page is not told of, until the next
   full frame; behind a change the page sees whose recording failed; an install claim in what the page has; uncertain reach;
   a reset, which a move over the project's border is; the excluded directory itself created, moved or removed.
3. A removal or a move inside an excluded directory at the root touches no ancestor below the root: `dir-versions` goes
   with its facts and no entries. With neither it is malformed.
4. A `file-update`, as `dir-versions` already, may be more than one revision on. `fromTreeRevision` still has to be the page's own: a lost
   frame ends the session.
5. A `file-update` names one link or one empty directory too, new or changed, not a regular file alone: supersedes ADR-0611's «naming
   one visible regular file». Its reach then has no descendants either. Only its last entry may be new to the page.
   A directory that holds something, several levels made by one call and an excluded directory take the full tree; the
   last is malformed as an update.

What the page sees and when is as before: one state for each change it sees, before that change's reply.

## Consequences

- The same install with the same counter: 163 s, 2.3 s of them in as many publications: 26 full trees, 109,086 entries.
  From the store (`--offline`) nothing changes: 11 full trees before, 10 now.
- Unpacking Astro (7,729 files, 3,398 directories) took 170 s, 108 s of them in 3,399 full trees, one for each directory:
  12 s now, 0.8 s and 2 full trees. Babel (30,820 files) was at half after 23 minutes, 585 s of them in publications: 66 s
  now, 3.1 s in them. Both trees are as `tar` makes them on Linux.
- `git clone` of rifty's shell sends the page one full tree for the whole command: not concerned.
- Several levels by one call: none in `tar` 6 and 7, `tar-fs`, `degit`, `tiged`, `create-vite`, `create-astro` (Node 24.16,
  counted), nor in rifty's `git`; hence no rule for them.
- Left: a removal, a move and a change of a directory that holds something, in what the page sees, send the full tree.
- Rejected: one frame for several changes. The page would see a write later than the program's reply.
- With `node_modules` at the root its plain writes were never sent. The moves and removals under it were, each as the full
  tree (841 moves); they go as facts now: 11.3 s in publications before, 0.4 s and 23 full trees now.
- The installed tree (22,092 paths) is the same before and after but for the times pnpm writes in two files of its own; the
  page's tree equals full collection after it.
- Proof: `workbench-project-vfs.test.ts`: the page's tree equals full collection after each of 400 random changes with hidden
  writes between them, moves over the border and `node_modules` made and removed.
