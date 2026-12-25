---
area: shell
status: draft
title: "`sed` past `s`: `\\1`, addresses, `p` and `d`; then awk"
created: 2026-06-08
why: project scripts read a version or a line with `sed -E 's/.*"(.*)".*/\1/'` and `sed -n 2p`; rifty has `s` alone and refuses the rest by name
user_story: As a developer, I want my project's release and build scripts to run, but `sed -n '/^v/p'`, `sed 1d` and `\1` stop at `NotImplementedError`.
sources: [packages/shell/tests/sed-readlink-uname-live.test.ts, docs/public/compat/shell.md, adr/shell/0088-coreutils-pure-js-builtins-strategy.md]
code: [packages/shell/src/commands/sed.ts, packages/shell/src/commands/_regex-match.ts, packages/shell/src/commands/_posix-regex.ts]
---

## Next, one PR (about 300 lines with live GNU rows)

- **Commands and addresses**: `N`, `$`, `/RE/`, `a,b`, `!` before `p`, `d`, `q`, `s`. `Script.read` parses them,
  `edit` tracks open ranges and must know the last line over all files (`$`).
- **`\1`…`\9` in the text**: `parsePattern` drops groups and the automaton has no positions, so
  `find` gives the whole match alone. The groups follow from the match: for each item of a `cat`, the
  mirrored automaton of the items after it, run back from the match's end, marks where they can
  begin; the item takes the longest end among those marks (POSIX: left to right, each longest). A
  repeat keeps its last turn. `grep` shares the engine: its own answers must not move.
- `\1` inside the pattern stays refused (`grep` too).

## Later

`sed -i`, `y`, `a`/`i`/`c`, labels. awk: an interpreter; the ready ports are emscripten WASM (a vendored
binary, ADR-0088 option B).
