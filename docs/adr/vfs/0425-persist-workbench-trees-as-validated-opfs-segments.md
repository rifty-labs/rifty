# ADR 0425: Persist Workbench trees as validated OPFS segments

Status: Accepted
Date: 2026-09-12

## Context

Delivery: PR #299; evidence `docs/backlog/vfs/reference/replica-public-scale-evidence.md`. T has 15,568
files / 73,637,414 bytes. Current native per-file median: drain 10.320 s,
fresh-process offline preload 4.465 s; target ≤2 s each. Independent DEC-2:
`/root/replica_decision`; evidence and mechanism inventory:
`docs/backlog/vfs/reference/segmented-replica-pickup.md`.

## Decision

1. Retain `OpfsFsSync` as the sync tree and durability owner. Add internal
   `installOpfsFs(root, {layout: 'replica'})`; default standalone installation
   remains per-file. Workbench owner and configured no-COI storage select the
   replica at this existing composition seam, using one captured namespace root.
2. Persist immutable binary segments plus one atomic HEAD containing their
   ordered content digests. Each segment authenticates its metadata and bytes;
   records carry exact canonical logical path, kind, timestamps and content
   digest/range. Deletions are tombstones. Unsupported future kinds/mode/link
   encodings reject; no guest overlay or new public filesystem semantics.
3. Logical mutation capture precedes native admission. The existing drain
   scheduler has one batch execution mode: preserve operation identities,
   registration order, progress watermarks, reporting timeouts and real-settle
   fences; one physical commit at a time. A batch failure affects every exact
   logical operation/path it carries. The existing uncapped sequence-aware
   failure ledger remains the only ledger. Per-file mode retains its lanes,
   ancestor fences and native-directory cache; replica mode needs none of them.
4. Write and close the complete segment before replacing HEAD through native
   `createWritable`/`close`. HEAD is the only storage commit point. A killed
   append exposes the old or new complete tree, never a committed partial batch.
   Replay authenticates every referenced segment and validates the whole logical
   tree before publishing its eager index/content. Unreferenced segments cannot
   become logical state. Native read failures remain loud acquired-state errors;
   deterministic invalid replica state takes explicit cold restoration, with
   a storage-layout diagnosis and no trusted old claims.
5. The paired async read surface reads fresh committed native bytes using the
   authenticated committed path/range/digest index. It never substitutes live
   cache bytes for storage proof or installer equality. Async mutations enter
   the same sync owner, then join its durability boundary. Metadata-only utimes
   persists too. Stamp trust remains a separate post-fence operation; saved
   replay does not wait for installation certification (ADR-0415/0417).
6. Compact by re-emitting a captured immutable live front through the same base
   writer, at a scheduler watermark. Trigger: appended bytes reach the base
   size (minimum 4 MiB), or 64 referenced segments. Later mutations follow that
   capture. Close the replacement HEAD before deleting superseded segments.
   Failed append/compaction retains the prior HEAD and exact ledger failures;
   quota repair permits a later successful persist. Cleanup cannot delete data
   reachable from HEAD; orphan reclamation does not certify logical durability.
7. Acquire a lifetime native exclusive SyncAccessHandle on a separate replica
   guard file before replay. Contention rejects under preferred too. This is
   physical single-writer exclusion for direct/configured SDK consumers, not a
   second Workbench lease. Keep the origin-wide Workbench UI lease unchanged.
   Never release the guard on a reporting timeout while native publication/GC
   can still settle; close joins real settlement, Worker death releases it.
8. The store moves from `/.rifty/workbench/v1` to `v2` under the selected root.
   Never hydrate legacy per-file project bytes. Existing definition materialization
   recreates projects; the Playground catalog starts empty. Report the legacy
   layout explicitly through storage-layout health. Preserve v1 native bytes;
   no migration or export prompt. Loss includes source edits, installed trees,
   cloned repositories and Git history absent from a definition. This is the
   user's 2026-09-01 breaking-change decision, including rejection of ADR-0165's
   available migration-reuse route. Public persistence defaults stay unchanged.

## Alternatives and mechanism inventory

- Existing OpfsFsSync + physical replica: selected. Reuses index/content,
  FsSync behavior, ledger, scheduler reporting/settle and installer cleanliness.
- New MemoryBackend-based ReplicaFsSync: rejected. Requires a new mutation
  observer, transferred durability owner and changed concrete consumers;
  MemoryBackend's input-buffer ownership differs from OpfsFsSync's copy barrier.
- Per-file + lazy/indexed hydration: measured and rejected in the goal's
  reference benchmarks; the file-open floor misses the budget and lazy sync I/O
  contradicts eager all-or-error preload.
- Snapshot reapplication instead of persisted node_modules: user rejected route
  R. No new provenance truth or network dependency on saved reopen.

Existing owners: OpfsFsSync ledger; OpfsDrainScheduler ordering; install claim
and stamp authority; OwnerVfsAppliedJournal page publication; project catalog
migration receipts; Workbench origin lease. None can arbitrate native HEAD for
an independently booted SDK Worker. Native exclusive guard supplies that one
missing physical constraint; no additional epoch, receipt or publication log.
A+B are one agent-owned unit: omit the temporary per-file delta substrate.

## Narrow supersessions

Only replica mode changes these clauses; remaining decisions stay active:

- ADR-0358 per-file parallel admission/directory fencing/cache → batched native
  execution; logical ordering, full stamp fence, ledger and reporting/settle stay.
- ADR-0072 direct paired OpfsVfs write-through/per-file hydration → commit/replay;
  eager memory-backed sync semantics and flush lifecycle stay.
- ADR-0393 and ADR-0411 native-tree traversal → validated replay; no partial ready
  or silent memory fallback on acquired-state I/O failure.
- ADR-0402 Decision 2 concrete pair/no-new-backend clause → replica installation;
  Decision 6's no namespace-keyed Workbench lease remains: native guard protects
  the physical replica, while the existing origin lease still protects Workbench.
- ADR-0392 per-file native equality lookup → committed native record bytes;
  cleanliness recheck and ordinary repair on unknown state remain.
- ADR-0419 configured no-COI installation carrier → same replica mode; public
  storage config, namespace capture and startup policy stay.
- ADR-0029 memory-only timestamps → durable replica metadata.

## Native evidence

Chromium 148.0.7778.96: a second Worker receives NoModificationAllowedError;
termination releases the guard; HEAD is old before close and after a pre-close
kill, new after close. Native guarantees:
[exclusive handle](https://fs.spec.whatwg.org/#api-filesystemfilehandle-createsyncaccesshandle),
[atomic writable publication](https://fs.spec.whatwg.org/#api-filesystemfilehandle-createwritable).
Product fault and performance carriers accompany the implementation; this native
probe alone does not certify the replica.

Replica batches capture final affected images/tombstones from the live front
at admission; intermediate applied writes need no second queued byte mirror.
The old native prewarm/external-refresh controls have no per-file substrate in
replica mode and throw named NotImplementedError; no production caller uses
them. Ordinary FsSync operations and default per-file controls retain behavior.

## Correction — 2026-12-24: the whole tree is written for garbage, not at every 64th commit

Decision 6 wrote the whole tree at every 64th commit, however little had changed: beside
an installed tree every 64th save of one file held the owner for the whole of it.
Only the trigger changes. Format, order of writes and reclamation stay.

- The tree is written when garbage (bytes of the listed segments minus what the committed
  tree alone would take) ≥ max(4 MiB, live tree), from 64 segments on ≥ the live tree, or at
  256 segments. Appended bytes alone no longer count: an install adds little garbage.
- While a path of an earlier commit is unsaved, the trigger of Decision 6 holds too
  (64 segments, or appended bytes): only the tree repairs such a path.
- The segment of the tree is refused: the same commit appends its batch alone, HEAD is not
  touched before. The disk gives back what the refused tree took a moment later, so these two
  writes are asked for again every 20 ms, for 1 s at most: on a full disk the report of a refused
  save comes that much later.
- A refused tree is asked for again with 4 MiB more garbage, or at most 256 commits later, not at each
  (for an unsaved path at each, as before). So a full disk can list more than 256 segments;
  before, every commit failed there.
- The batch does not fit the committed tree (a removal failed, then another kind of entry took
  the path): the commit writes the tree. Before, such a path waited for the next tree.
- The tree is captured only when the batch is taken, before the first await; what a commit writes
  is decided there. Captured after a refusal it held half of the next batch: a file it was
  replacing was gone while the save was reported clean.
- 256: the pause (0.3–0.5 s beside 74 MB) comes a quarter as often, HEAD is ≤ 17 KB. Price: a
  project closed just before the rewrite opens slower, 252 listed segments against 59: mostly
  60–130 ms (17–30 %) of 0.3–0.4 s, up to 480 ms on a busy machine. Opening the
  segment files in parallel did not help.
- Disk: the listed segments take at most twice the live tree (or it + 4 MiB) plus the batch,
  where the tree finds room.
- Worse than before, on a nearly full disk only; the save is reported, the saved tree stays:
  - garbage smaller than the live tree stays for up to 256 commits, before for 64; after a
    refused tree larger garbage stays too, until the tree is asked for again;
  - an append writes a longer HEAD than a tree does: 67 bytes a segment, so up to 13 KB
    more than before. Also a batch ≥ 4 MiB that replaces most of the tree can miss by 67 bytes.
- Damage in a listed segment was replaced by chance at the 64th commit or after 4 MiB of
  appended bytes, now by a later tree, once a read has found it by the next commit; until then
  the next open reports it (Decision 4). Found while a tree is being refused, it fails the
  commit: nothing is appended to a segment known to be damaged.
- Rejected: merging the small segments into one. It read segments back and retried inside a
  commit; 13 orders of failures were found where a tree or a save was lost that Decision 6 kept.

## Correction — 2026-12-31: a failed append can have replaced HEAD

Decision 6 «Failed append/compaction retains the prior HEAD» does not hold for one failure: a read
finds a listed segment damaged, or cannot read it, while an append is being written. Its HEAD lands
and lists the batch beside the damage; the commit fails, so its paths are reported unsaved, and the
next commit writes the whole tree.

Left open: a reopen after that failure and before the next write. The whole project is unavailable,
not the batch alone, as it is with the prior HEAD, which lists the same segment. Nothing writes the
tree without a program's write (`docs/backlog/vfs/replica-damage-found-reopen-before-next-write.md`);
one damaged segment costs the whole tree
(`docs/backlog/vfs/replica-one-damaged-segment-loses-project.md`).
