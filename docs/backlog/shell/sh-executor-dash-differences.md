---
area: shell
status: draft
title: "sh executor: known differences from dash"
created: 2026-12-18
why: "the sh-file executor (ADR-0618) runs pnpm/cmd-shim launcher forms as dash and refuses what is outside its tables; these readings inside the tables still differ from dash, declared rather than silent"
sources: [packages/shell/tests/script-execution.test.ts, docs/public/compat/shell.md]
code: [packages/shell/src/script-execution.ts, packages/shell/src/script-commands.ts]
---

## Ceiling

| Class | Authority | Loud drift anchor | Kill condition |
|---|---|---|---|
| `platform-gap` (sh files run as dash only for pnpm 11.5.2 / cmd-shim 7 launcher forms and the executor's tables) | ADR-0618; compat `shell.md` «Shell file execution» ⚠️ | `script-execution.test.ts` «declared differences from dash»: dash's reading next to rifty's, both pinned, live dash 0.5.12 | the last shell PR: each row below fixed (its pinned row deleted), compat ✅ |

## Differences (probe = the pinned row of the same name)

- **A file without its interpreter shadows a program on `PATH`**:
  `PATH=shadow:$PATH; echo a | sed s/a/b/` with `shadow/sed` `#!/no/such/interpreter`.
  dash searches on and prints `b`; rifty stops there → `shell.script.external-command`.
- **dash's own variables**: `PS1` `$ `, `PS2` `> `, `PS4` `+ `, `OPTIND` `1`, `PPID`, `IFS`
  ` \t\n` are unset in rifty.
- **dash's `PATH` when the environment has none**: dash sets
  `/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`. rifty leaves `PATH` empty and
  searches `/bin:/usr/bin` (`command -v sed`: `/bin/sed`, dash `/usr/bin/sed`).
- **Environment names**: dash drops a name that is no variable name (`a-b`) and keeps
  `__proto__`. rifty passes `a-b` on at `exec` and loses `__proto__`.
- **A file without the execute bit**: it starts, and `PATH` finds it. dash gives 126
  `Permission denied` or skips it. `[ -x ]` reads the bit.
- **An empty substitution**: `false; x=$(); echo $?` prints 0 in dash, 1 in rifty (the
  status before it).
- **A line number inside backticks**: dash counts from the backtick body (`1:`); rifty counts
  from the file (`4:`).
- **spawn of a path through a file** (`./tool/.`, `./tool/x`): Node reports `ENOTDIR`, rifty
  `ENOENT` (`ChildCommandLookup` carries ENOENT/EACCES only).
