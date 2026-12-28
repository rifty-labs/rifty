---
area: runtime-wasi
status: draft
title: "A WASI program's unlink of the install record revokes its claim, as a JS program's does"
created: 2026-12-28
why: the removal of `node_modules/.rifty-install-stamp.json` is its revocation (ADR-0261 correction 2026-12-28); for WASI that holds only by reading
code: [packages/runtime-wasi/src/syscalls/path.ts, packages/runtime-js/src/ipc/sync-rpc-fs.ts]
---

## Context

`path_unlink_file` and `path_remove_directory` call `syncMirror().rmSync`; in a guest worker that is
`SyncRpcFs` (`FS_METHODS.rm`), the owner handler JS `fs.rmSync`/`unlinkSync` reach. So a WASI rimraf
of `node_modules` should revoke the claim and succeed. No wasm fixture calls `path_unlink_file` on a
tree; no row proves it.

## Next

A wasm fixture (or an existing WASI binary that removes a tree) removes `node_modules` of an installed
project: exit as Node's, tree as Node's, `npm run` after it does not say installed.
