# vfs owner

Pure virtual filesystem abstractions, in-memory/snapshot/OPFS-backed stores, path and symlink
resolution (`LinkResolvingFsSync`), replica persistence codecs and drain scheduling, mount tables,
and archive/overlay utilities belong here.

Process-level `node:fs` semantics, file descriptors, and sync-RPC framing belong in `runtime-js`;
owner-worker admission, install-claim guards, and cross-realm publication belong in `workbench`.
