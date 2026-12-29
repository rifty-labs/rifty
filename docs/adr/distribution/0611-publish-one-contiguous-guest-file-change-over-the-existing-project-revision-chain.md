# ADR 0611: Publish one contiguous guest file change over the existing project revision chain

Status: Accepted
Date: 2026-12

## Context

On b29cd6087 a COI guest writing 256 × 64 KiB into one gitignored file alongside
600 other files delivered 157,541 Files entries and 158,796,191 inline bytes.
SCM never refreshed. Delaying publication would change the state observable at
each child reply.

## Decision

Supersedes ADR-0275's full snapshot representation for two guarded changes.
Keep its cursor, state envelope, publication barrier and failure policy.
After ADR-0599's reach check, one contiguous nonstructural revision
naming one visible regular file can carry that file and the complete chain of
ancestor versions below the root. The owner uses the same inline limit and bytes
as full collection. No other entry or excluded-directory marker can change.

For changes strictly below excluded directories, e.g. `app/node_modules/pkg/x`,
`dir-versions` carries each changed visible ancestor once, parent first. Bounded
journal reach proves the parents are directories. Creating, moving or removing
the excluded directory itself names it or a higher path, forcing a full walk.
Private install claims preserve ancestor versions and also fall back. Rename
and remove facts still precede Files notification, with both endpoints checked
against the excluded paths and the supplied ancestors.

The guard must start at the page revision and cover every subsequent revision.
Gaps (including suppressed or recovered writes), uncertain reach, resets and
other batches use full collection when published. Initial state, snapshot
requests, background publication and host commit reflection remain full.

The page checks the chain against its bound mirror, applies it atomically and
notifies the usual listeners of the complete state. Incomplete or mismatched
updates fail the session. No new acknowledgments or peer state. This is the
private Workbench protocol shipped in one build. Old decoders reject the new
discriminant. Service Worker and sync-RPC frames are unchanged.

## Consequences

Ordinary guest file publication reads and sends only the path and capped file.
A subscribed Files view still lists all visible metadata. The mirror reuses
path order on overwrites and sorts on demand after creates or full replacements.
A create invalidates the directory index until the next mirror directory read.
Atomic reads still ask the owner. SCM can still walk the repository and hash
tracked files on each write. Durability and recovery are unchanged.

## Corrections

- 2026-12-29 (ADR-0741): «The guard must start at the page revision and cover every subsequent revision» no longer
  stands. A revision that changes nothing the page has, a write outside the project say, is passed over; one the page
  may have missed still takes the full tree. `dir-versions` may carry facts alone.
- 2026-12-29 (ADR-0741): «one visible regular file» is one link or one empty directory too.
