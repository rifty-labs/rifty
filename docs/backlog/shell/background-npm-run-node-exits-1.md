---
area: shell
status: draft
title: "`npm run <script> &` ends `Exit 1` when the script starts `node`"
created: 2026-12-23
why: "`npm run <script> &` typed in the Workbench terminal fails with no word of why; in bash the script runs in the background"
sources: [packages/shell/src/shell.ts, packages/workbench/src/workers/workbench-project-runtime.ts]
code: [packages/shell/src/shell.ts, packages/workbench/src/workers/workbench-project-runtime.ts]
---

## Context

Observed in Chromium (PR #1011 review), the same on main `c9ec2f40b`; `"file": "node f.js"`, `"ok": "echo ok"`:

| line | `jobs` after it |
|---|---|
| `npm run file` | (foreground: `f ran`, exit 0) |
| `npm run file &`, `npm run e &` (`node -e …`) | `Exit 1` |
| `npm run ok &` | `Done` |
| `sh -c "node f.js" &`, `node &` | `Done` |

`npm run file > o.txt &` leaves only the banner `> node f.js` in the file. The cause is not known: the
job's error text goes to `onChunk` after the prompt is back, and the probe did not capture it.

## Options or Next

Capture that text first (browser row, `npm run file &` reaches `Done`), then fix where it points.
A `npm run dev` the Workbench serves itself takes another path and was not measured.

## Reversibility

REVERSIBLE.
