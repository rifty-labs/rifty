# vfs owner

Pure virtual filesystem contracts (`FsSync`, `VfsError`, path normalization,
stat/link resolution), storage backends (`memory*`, `opfs*`, `layered-fs-sync`),
sync mirror helpers (`sync-mirror`, `shm-mirror-*`), and boot/storage helpers
belong here. Every module is runtime-agnostic with no dependency on kernel,
runtime-js, shell, or workbench.

Node `fs` builtin shims, fd tables, and sync-RPC framing belong in `runtime-js`;
Worker/SAB spawning in `kernel`; project mounts, guest layout, and owner authority
in `workbench`.
