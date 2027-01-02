---
area: runtime-js
status: draft
title: "`node --test --watch` and `run({ watch: true })` are refused"
created: 2026-12-28
why: "Node reruns the test files an edit reaches; here a suite is started again by hand"
sources: [docs/public/compat/test.md, "ADR-0700", "ADR-0734"]
code: [packages/runtime-js/src/node-cli-invocation.ts, packages/runtime-js/src/builtins/node-test/node-test.ts, packages/runtime-js/src/builtins/watch-mode/files-watcher.ts]
---

## Context

Node's runner (`lib/internal/test_runner/runner.js` `watchFiles`) takes a `FilesWatcher` that says which test files loaded a
changed file (`owners`), tells `'changed'` with the event's type, watches the whole directory when the line names no
file, drops the files of one owner (`unfilterFilesOwnedBy`) and ends by an abort signal. The watcher of `node --watch`
(#1890) restarts one program: it has the reports of loaded files and a watcher for each, none of the rest.

A program that catches the refusal and then declares its tests loses their failures: `try { run({ files: ['./x.js'], isolation:
'none', watch: true }); } catch {}` (or `rerunFailuresFilePath`), then `test('fails', () => { throw new Error('boom'); })`: the body
runs, no report, exit 0. Without the `run()` call: the report, exit 1; a fallback to `run()` without `watch` reports, exit 1. rifty
only, `node` children in the kernel Worker (parity runner `child-worker`), `main` 3bf532dad0, 3 runs, 2027-01-02.

## Next

Those members in `watch-mode/files-watcher.ts`, given to the runner in place of the refusal; `test:watch:drained` and
`test:watch:restarted` come with Node's own files. Rows: an edit of a test, of a module two tests load, a new file.
