# `@riftydev/vfs` source

Belongs:
- the interfaces (`types.ts`, `fs-sync.ts`), errors, path and stat vocabulary, `#!` reading;
- stores: `memory*`, `vfs-nodes.ts`, `layered-fs-sync.ts`, primordial-only tree traversal (`describe-tree.ts`), `opfs*` (one write-through owner, `opfs-sync.ts`), and their selection (`boot.ts`, `opfs-storage.ts`);
- the realm's view over a store: `sync-mirror.ts`, `links.ts` (the one follower of links, ADR-0596) and the Linux syscall answers `node:fs` and WASI share (`hard-link.ts`);
- `mirror/`: a tree replicated to another realm.

Not: Node's argument checks and error text (`runtime-js/src/builtins/fs-*.ts`), WASI fds and rights (`runtime-wasi`), snapshot binary codecs (`isolate-guest`), git or npm layouts. A store never follows a link.
