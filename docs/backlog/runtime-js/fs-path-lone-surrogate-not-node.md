---
area: runtime-js
status: draft
title: "An fs path with a lone surrogate names one file on every call and every host, as Node's U+FFFD name"
created: 2026-12-22
why: Node turns every fs path into UTF-8 bytes (a lone surrogate → U+FFFD); rifty keeps it on some routes and replaces it on others, so a child's write and its next call can name two different files
user_story: As a dev whose program builds a file name by slicing a string (an emoji cut in half), I want the file I wrote to be the one I read, rename and list, but today a child realm reaches a different name depending on the call
sources: [PR-1002]
code: [packages/runtime-js/src/ipc/sync-rpc-fs.ts, packages/runtime-js/src/ipc/fs-rpc-protocol.ts, packages/runtime-js/src/builtins/fs-path.ts]
---

## Context

Node v24.16.0 (Linux, 2026-12-22):

```sh
node -e 'const fs=require("fs"),os=require("os"),path=require("path");const d=fs.mkdtempSync(path.join(os.tmpdir(),"s"));const p="/abc\uD83D";fs.writeFileSync(d+p,"x");console.log(fs.readdirSync(d).map(n=>[...n].map(c=>c.codePointAt(0).toString(16))),fs.existsSync(d+"/abc\uFFFD"));fs.renameSync(d+p,d+"/r");console.log("rename ok")'
# [ [ '61', '62', '63', 'fffd' ] ] true
# rename ok
```

Every call maps the path the same way: the file is `abc\uFFFD`, reached by either spelling.

rifty, child realm over the sync bridge (`SyncRpcFsSync`): a request carried as JSON
(`rename`, `rm`, `mkdir`, `readdir`, `lstat`, `realpath`, `symlink`, `chmod`, `utimes`, …:
`callFs`; and `writeChunk`, whose binary body carries the path as a JSON string since PR #1002)
keeps the lone surrogate; one carried as a binary path body (`exists`, `stat`, `statOrNull`,
`readFileHead`, `readChunk`, `writeRange`, `fsync`) is UTF-8 encoded with U+FFFD. So a child's
`writeFileSync(p)` then `readFileSync(p)`/`existsSync(p)` misses the file, and a whole-file write
over 256 KiB relayed through a parent (nested `worker_threads`) keeps only its last piece: the
parent's `exists` misses the file its first piece made, so the next piece truncates. A rename
after the write finds it (pinned: `sync-rpc-fs-write-chunk.test.ts` «a path with a lone
surrogate»; the relayed row one piece). The owner realm (direct store) keeps the surrogate on
every call: consistent, but `readdir` shows a name Node never produces.

## Question

Where does the path become Node's bytes-equivalent string — once at the fs builtin boundary
(`fs-path.ts`, every host and member), or in each transport — and what does `readdir` of a store
that already holds a surrogate name return?
