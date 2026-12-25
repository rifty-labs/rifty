---
area: shell
status: draft
title: "`> file` in the Workbench: a dev server can build the emptied file"
created: 2026-12-23
why: "`sed … src/a.js > src/b.js` or `node gen.js | cat > src/b.js` with webpack running sometimes builds the empty module and reloads the page; Linux leaves microseconds between the two changes, the Workbench tens of milliseconds"
sources: [packages/runtime-js/src/builtins/fs-watch.ts, packages/workbench/src/workers/workbench-project-vfs.ts, tests/e2e/helpers/webpack-dev-server-scenario.ts]
code: [packages/shell/src/fds.ts, packages/workbench/src/workers/workbench-project-vfs.ts]
---

## What happens

`>` empties the file before the command starts (bash), the command's text is the next mutation. The
project guard admits, records and publishes each one. `fs.watch` polls the store every 250 ms, so a
poll between the two reads an empty file. `printf … > src/index.js`, 20 edits, every host mutation
held 150 ms longer: 11 empty builds, 11 full reloads. Without that: one confirmed in about 150 edits,
and one browser probe red (`webpack-dev-server.spec.ts`, `previewNavigations`).

`echo`, `printf` and `cat <<EOF` with one lone `> file` do not have it: they read no file, so the shell
takes their text first and writes once (`fds.ts` `loneOutput`). This item is every other command.

## Tried in #1014, dropped

- **Hold the guard until the first write or the end of the turn**: writes of two opens of one file
  changed order, refusals were lost, `echo x | cat empty - > f` still showed the empty file.
- **Empty the file with the first write**: silent data loss (`echo text > f 2> ../t/f` left `f` empty;
  `{ echo bg > f & cat a > g; } > f` too), `rm f > f` brought `f` back.
- **Publish the emptying with the next revision**: the shell stayed as bash, the journal and the page
  were right, webpack still built the empty file: its watcher polls the store, not publications.

## Done when

The slowed 20 edits with `cat src/index.new.js > src/index.js` give 0 empty builds and 0 reloads, and
the lines above still end as in bash.
