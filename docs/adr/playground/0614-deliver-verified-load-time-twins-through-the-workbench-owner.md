# ADR 0614: Deliver verified load-time twins through the Workbench owner

Status: Accepted
Date: 2026-12

## Context

Original npm leaves the native entries on disk. Synchronous Worker XHR
follows redirects, sends same-origin cookies and buffers the whole body
before notifying the caller. The registry route requires anonymous reads,
redirect refusal and byte limits.

## Decision

COI Node Workers filter resolved paths and package names in memory. On
first match the Worker reads the catalogue over sync RPC. The async owner
loads npm-client's delivery module at that point. Only an exact catalogue
hit requests a root. Nested Workers relay both calls.
The owner validates the rule and registry scope, verifies SHA-512 against
the exact twin's metadata, extracts into private storage and records file
digests last. Gate the mount on this version's subtree in the full
persistence ledger. Each version owns one flat `.twin+` directory beside
`tree`, keyed by registry, name and version. Project open gates on container
durability. Save and reset carry the directories with the project. Before
download, persist the empty version directory. Delete plus recreate on
retry clears failed subtrees. Non-recursive mkdir keeps every mutation
inside the version, including quota recovery. On reopen verify every file against the record.

Mechanism sweep (fault classes, Class-kill) — npm-client installer-walk
shares pending tarballs and installer-sources shares metadata for one install.
Neither owns publication across running programs. Private guest writes
bypass project publication (ADR-0531). Each open project shares one promise
per twin through publication and evicts failures. Close unregisters delivery,
aborts downloads and joins those promises before project storage can change.

## Consequences

- No package discovery scan. The first matching resolution can block on I/O.
- Each Worker sees only its requested packages under `/.rifty/twins`.
  Guest locks and trees never receive those bytes. Cache trust starts with
  the configured registry. Offline reuse requires a verified cache hit.
- Existing install-time Rollup shims keep their installed companion.
  Direct readers and bundler-internal resolution still see original files.
