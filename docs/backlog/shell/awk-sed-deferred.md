---
area: shell
status: draft
title: "Capture groups and in-place editing in sed, then awk"
created: 2026-06-08
why: release scripts extract a version with `sed -E 's/.*"(.*)".*/\1/'` or update a file with `sed -i`
user_story: As a developer, I want my project's version and release scripts to run without manual edits.
sources: [packages/shell/tests/sed-readlink-uname-live.test.ts, docs/public/compat/shell.md, adr/shell/0088-coreutils-pure-js-builtins-strategy.md]
code: [packages/shell/src/commands/_sed.ts, packages/shell/src/commands/_regex-match.ts, packages/shell/src/commands/_posix-regex.ts]
---

## Capture groups

- **`\1`…`\9` in the text**: `parsePattern` drops groups and the automaton has no positions, so
  `find` gives the whole match alone. The groups follow from the match: for each item of a `cat`, the
  mirrored automaton of the items after it, run back from the match's end, marks where they can
  begin; the item takes the longest end among those marks (POSIX: left to right, each longest). A
  repeat keeps its last turn. `grep` shares the engine: its own answers must not move.
- `\1` inside the pattern stays refused (`grep` too).

## In-place editing

`sed -i[SUFFIX]` needs live GNU rows for contents, mode, symlinks, backups and failed edits.

## Other gaps

`first~step`, `,+N`, `,~N`, multiline mode, `y`, `a`/`i`/`c`, blocks, labels, hold space, script files.
awk needs an interpreter. Ready ports use emscripten WASM (vendored binary, ADR-0088 option B).
