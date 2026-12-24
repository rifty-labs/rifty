---
area: runtime-js
status: draft
title: "child_process: a file URL as cwd throws; exec ignores uid, gid, argv0 and does not check its command"
created: 2026-12-23
why: "`exec(cmd, { cwd: new URL('.', import.meta.url) })`, ordinary in an ES module script, throws a code-less TypeError where Node runs the command; `exec` with `uid`/`gid`/`argv0` runs as if they were not given"
sources: [PR-1012]
code: [packages/runtime-js/src/builtins/child_process.ts, packages/runtime-js/src/builtins/child_process-exec-file-args.ts]
---

## Context

Found in the review of PR #1012 (`promisify(exec)`), 2026-12-23, at `39f53197a`; `exec`, `execFile` and
`spawn` themselves are `main`'s. Each call run in the in-process parity runner against live Node v24.16.0
(unprivileged login); `dir` = `pathToFileURL(process.cwd() + '/')`:

| call | Node | rifty |
|---|---|---|
| `exec('true', { cwd: dir })`, `spawn('true', { cwd: dir })` | exit 0 | throws `TypeError: p.startsWith is not a function`, no `code` |
| `execFile('true', { cwd: dir })` | exit 0 | throws `ERR_INVALID_ARG_TYPE` (`"options.cwd"` must be a string) |
| `exec('true', { uid: 'abc' })`, `{ argv0: 5 }` | throws `ERR_INVALID_ARG_TYPE` | exit 0, the option ignored |
| `exec('true', { uid: 0 })` | throws `EPERM` | exit 0, the option ignored |
| `exec(5)` | throws `ERR_INVALID_ARG_TYPE` (`"command"`) | throws `TypeError: word.startsWith is not a function`, no `code` |
| `exec('')` | throws `ERR_INVALID_ARG_VALUE` | exit 0 |
| `exec('ab\0')` | throws `ERR_INVALID_ARG_VALUE` | exit 127 |

2026-12-23, PR #1046 review, in-process against Node 24.16.0: at a `timeout`, an abort or `maxBuffer` Node
closes its ends of the child's pipes, rifty only stops collecting. So a child that catches `SIGTERM` and
then writes with `process.stdout.write` gets `EPIPE` in Node if it runs on after the write (unhandled:
exit 1, the callback an error; with `process.exit(0)` right after the write Node closes with 0 too);
in rifty the write succeeds and the child closes with 0. After a `timeout` rifty's callback then gets no error;
after an abort or `maxBuffer` it gets Node's (`ABORT_ERR`, `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`). With
`console.log` the callbacks agree.

`execFile` refuses `uid`/`gid`/`argv0` by name (`validateExecFilePlatformOptions`); `exec` hands `spawn` only
`cwd`, `env` and `signal`. Compat: `process.md`, row «`execFile()` buffered adapter». No match in
`docs/backlog/` for a `URL` cwd (search 2026-12-23); `argv0` of `spawn`: `child-process-spawn-argv0`.

2026-12-24, PR #1226 review, against Node 24.16.0. The synchronous forms take a `URL`, a `Buffer` and
non-string arguments (parity `child_process/sync-forms`); `spawn` and `execFile` do not: `spawn('echo', [123])` throws
`word.replaceAll is not a function`, `spawn('node', ['a.js', 5])` gives the child a number in `process.argv`.
In every form, synchronous too, a NUL in an argument or in `env` starts the command where Node throws
`ERR_INVALID_ARG_VALUE`, and `stdio: 'bad'` is called valid in Node. A synchronous call's `timeout` starts
once its `node` Worker is admitted: waiting for a running package install is not counted. After a
synchronous call's `timeout` or `maxBuffer` the child's pipes stay open, as `exec`'s above: a child that
catches the signal and writes gets no `EPIPE` (Node exit 77 of a probe that exits on it, rifty 88).
A stream without a descriptor in a synchronous `stdio` starts the command; Node refuses it.

## Next

Owner runtime-js. Trigger: a package or script passing a `URL` cwd, or the next change to `exec`'s arguments.
Failing parity rows first, one per row above.
