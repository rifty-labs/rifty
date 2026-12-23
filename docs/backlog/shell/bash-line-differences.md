---
area: shell
status: draft
title: "Typed lines: known differences from bash"
created: 2026-12-23
why: "a typed line runs as bash's (ADR-0618 tree); these readings inside what it accepts still differ, declared rather than silent"
sources: [packages/shell/fixtures/bash/command-lines-bash-5.json, packages/shell/tests/_bash-fixture.ts, docs/public/compat/shell.md]
code: [packages/shell/src/runner.ts, packages/shell/src/fds.ts, packages/shell/src/script-syntax.ts]
---

## Differences (probe = fixture row, rifty's reading in `DIFFERS`)

- **A write to a closed fd** (`echo ok >&-`): bash's `write error`, 1; rifty drops it, 0. `differs-write-to-closed`.
- **An open redirect follows its path, not the file**: `{ echo a; mv out old; echo b; } > out` puts
  `b` into a new `out`. `differs-moved-while-open`.
- **Words of a redirect expand on the command's own fds**, not on the redirects before them
  (`2>err <<< "$(echo warn >&2)"`). `differs-redirect-word-stderr`.
- **A redirect alone**: the status of a substitution in its word is dropped (`> $(…; false)` → 0).
  `differs-redirect-word-status`.
- **A quoted here-document delimiter holding `$`** (`<<"$E"`) never closes the body; the warning
  names it. `differs-delimiter-dollar`.
- **A subscript with blanks** (`a[1 + 2]=x`) is a command name, 127; without blanks: `shell.array`.
  `differs-spaced-subscript`.
- **`cd -`**: a directory named `-`; `PWD` and `OLDPWD` are not set. `differs-cd-dash`.
- **An fd above 2 stays in the shell**: `sh -c 'echo x >&3' 3>f` → `3: Bad file descriptor`; a
  program does not get it either. `sh-line-exit.test.ts` «declared differences».
- **A reader takes its whole input**: `{ head -n 1; cat; } < f` leaves nothing for `cat` (GNU `head`
  seeks back). Kill: commands read incrementally (`shell/buffered-stdin-ignores-read-length`).
