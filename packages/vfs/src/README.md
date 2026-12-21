# vfs owner

Virtual filesystem core: the in-memory tree (`memory.ts`, `memory-backend.ts`,
`vfs-nodes.ts`), the synchronous `FsSync` contract and mirror (`fs-sync.ts`,
`sync-mirror.ts`), symlink/mode/path/stat primitives (`links.ts`, `path.ts`,
`stat-metadata.ts`, `errors.ts`, `interpreter-line.ts`), template-layered
overlay (`layered-fs-sync.ts`), primordial-only tree traversal for guest-safe
capture (`describe-tree.ts`), and OPFS persistence/preload/write-through storage
(`opfs*.ts`, `boot.ts`, `mutation-intent.ts`, `storage-options.ts`).

Node `node:fs` surface, file descriptors, and stream wrappers belong in
`runtime-js`; snapshot binary codecs in `isolate-guest`; cross-realm sync-RPC
transport in `io`/`kernel`; project catalog and durability lifecycle in
`workbench`.
