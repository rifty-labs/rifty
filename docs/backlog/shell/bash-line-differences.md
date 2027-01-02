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
- **`cd` reads no `CDPATH`** (`bash-program.md`): `sh -c 'CDPATH=sub; cd ""'` goes to `sub` in dash 0.5.12
  and stays put in rifty; bash 5.3 refuses `""` either way (`null directory`), as rifty.
- **`cd -P ""` in `sh`** (`-LP`, `HOME=; cd -P`, `OLDPWD=; cd -P -` too): `can't cd to `, 2; dash 0.5.12 stays, 0, with a physical `PWD`, and sets `OLDPWD` (`cd -P -` also prints the cwd). `unset HOME; cd` (`-P` too): 0 and stays in both; dash sets `OLDPWD` to the cwd, rifty keeps the old one (`reference/shell-probe-2027-01-02`).
- **A syntax error in `eval`'s or `.`'s text**: none of its lines run; bash runs those before it.
- **`. file x`** gives the file's `$1`… back after it, also where the file did `set -- …` (bash keeps
  the file's then).
- **A `PS4` that is no syntax** (`${x`, `$(x`) is told of in rifty's words; bash says
  `bad substitution`, or runs what it can of `$(x`. One that fails under `set -e`: refused (`shell.prompt`).
- **`X=1` before a call or `eval`, with a `local X` too**: one variable to bash, two here. An
  `unset X` below the function takes back the inner one only; after `X=1 eval 'local X; unset X'` the
  outside shows; `local X` one call further down does not take the caller's value; `X=1 local X` has none.
- **`unset`**: `-fv` together takes `f` (bash: an error); an exported `local X`, unset and set again, is
  not exported; `$LINENO`, `$FUNCNAME`, `$BASH_SOURCE` stay after it, and are no
  function's own (`local LINENO=5`).
- **`set -u; ${#BASH_SOURCE[0]}`** outside a file ends the line; bash: 0. With `PATH` unset `. lib`
  names the file `./lib`, bash `lib`.
- **`$LINENO`** counts from 1 in every typed input, as `bash -c`; an interactive bash goes on counting.
  Inside backticks, a here-document and a `$(…)` of several lines it can be another line than bash's.
  A seed that names it (`RANDOM=LINENO`) is `shell.special-parameter`; a program does not get an
  exported one.
- **`set -x`: what a command itself assigns** (`x=7 cmd`, in `sh -c` too) is not yet seen by its trace's
  `PS4='$x '`; `export A=1 2> log` traces `A=1` outside the log.
- **`cd`'s diagnostics** name no shell, and in a file `.` reads neither the file nor the line; so in `sh -c`.
- **`local x` of an exported variable**, without a value: a program does not get `x`; bash passes
  the outer value.
- **`> /dev/stdout`** (and `/dev/fd/N`) shares the open file; Linux opens it again, truncated.
  `differs-dev-stdout-reopens`.
- **Globs match before a later word's `$(…)` runs** (`echo *.js $(touch out.js)`).
  `differs-glob-after-substitution`.
- **Bash's other own variables** are empty as text (`[[ -z $BASH_VERSION ]]` is true) and at the terminal `[ -v PPID ]` is false. At
  the terminal: `_`, `BASH`, `BASHOPTS`, `BASHPID`, `BASH_ARGC`, `BASH_ARGV0`, `BASH_COMMAND`,
  `BASH_ARGV` with positional parameters, `BASH_LINENO` in a function, `BASH_LOADABLES_PATH`, `BASH_MONOSECONDS`, `BASH_SUBSHELL`, `BASH_VERSINFO`,
  `BASH_VERSION`, `COMP_WORDBREAKS`, `DIRSTACK`, `EPOCHREALTIME`, `GROUPS`, `HISTCMD`, `HISTFILE`,
  `HISTFILESIZE`, `HISTSIZE`, `HOSTNAME`, `HOSTTYPE`, `MACHTYPE`, `MAILCHECK`, `OPTERR`, `OPTIND`, `PIPESTATUS`,
  `PPID`, `PS1`, `PS2`, `SHELLOPTS`, `SHLVL`, `SRANDOM`, and `SHELL`, `TERM`, `COLUMNS`, `LINES` the environment
  lacks; in `bash -c` and a bash file `BASH_LOADABLES_PATH`, `BASH_MONOSECONDS`, `COMP_WORDBREAKS`, `HISTCMD`,
  `OPTERR`, and `SHELL`, `TERM` the same way. An arithmetic operand of `[[ … ]]` refuses each by name
  (`shell.special-parameter`), `((…))` and `$((…))` those that are numbers, but for a terminal's `MAILCHECK`,
  `HISTSIZE`, `HISTFILESIZE`, `HISTCMD`, `BASH_ARGC` and `_`, which count as 0;
  `~+`, `~-` and `~user` stay text. `differs-shell-variables`.
- **Common checks of them, not told** (probe on main `bbd24cd9be` against bash 5.3.9, terminal row as `bash -i`):
  - At the terminal `[ -n "$BASH_VERSION" ] || echo not-bash` says `not-bash`; a `.bashrc`'s `[ -z "$PS1" ] && return`
    takes the shell as non-interactive; `false | true; (exit $PIPESTATUS)` is 0 (bash 1); `[ "${BASH_VERSION%%.*}" -lt 4 ]`
    and `[ "$PIPESTATUS" -eq 0 ]` are `integer expected`, 2 (bash 1). `${PIPESTATUS[0]}` is `shell.array`; in `bash -c`
    and a file `$PIPESTATUS` is refused by name.
  - `[ -v TERM ]` with no `TERM` in the environment: 1 at the terminal, in `bash -c` and a file (bash sets `dumb`: 0).
  - `bash -c`, a file: `p=PPID; [ -v "$p" ]` is false, so `HOSTNAME`, `BASHPID`, `PIPESTATUS`, `SHELLOPTS`, `BASHOPTS`
    (`UID`, `EUID`, `OSTYPE` answer as bash). A written name is refused at parse (`script-syntax.ts` `checkBash`), a
    computed one reaches `test-expression.ts` `-v` unchecked; `[[ -v "$p" ]]` is refused by name. Slice D of
    `bash-indexed-arrays.md`.
  - Why: `word-syntax.ts` `special()` checks a name only in a bash program or `[[ -v … ]]` (a numeric `[[` operand:
    `Expansion.lacks`); at the terminal any name a session may hold passes as empty (`bash-program.ts` `checkBashVariable`).
  - Next, no code: one table — each own variable real scripts read (`bash` and `bash -i` 5.3.9, the corpus) × terminal /
    `bash -c` / file today (empty, a value, refused) × bash's — with per name «hold a value» (the bash version rifty
    answers as, ADR-0093 note 2026-12-23; the window's size; `UID` of rifty's user) or «refuse when read», and where a
    value would lie. What rifty names itself (bash version, user) is an ADR decision.
- **A wrong number, not told**:
  - At the terminal `${COLUMNS:-80}`, `${LINES:-24}` and their `:=` take the operand's word where bash has the window's size, and
    `:+` is empty where bash takes the word, in `[[ … -lt … ]]` and `$((…))`: `[[ ${COLUMNS:-80} -lt 100 ]]` is true
    in a window of 120, bash: false (`asks` in `expansion.ts`). `:?` ends the line with its message, bash goes on.
  - `$((…))` and `${x:…:…}` inside an operand of `[[ … -lt … ]]` read a name bash holds as empty: at the terminal
    `[[ $((${BASH_VERSION%%.*})) -lt 4 ]]` is true, bash: false; in `bash -c` a `TERM` or `SHELL` the environment lacks.
    Proposed: `sum: from.sum ?? true` in `Expansion.number`, which now drops the operand's `'test'`. Tried on this
    line alone: it is refused by name then.
- **Assigning a name bash keeps to itself** makes an ordinary variable: `SHELLOPTS=3`, `BASHOPTS=3` (bash:
  readonly, the line ends), `BASH_ARGC=3`, `BASH_ARGV=3`, `BASH_LINENO=3`, `BASH_COMMAND=3`, `HISTCMD=3`,
  `DIRSTACK=3`, `GROUPS=3`, `_=3` (bash: no effect), `((GROUPS = 3))` (bash: no effect, status 1).
- **How many numbers of a seed** some forms take: `${RANDOM:0:2}`, `${RANDOM#1}`, `${RANDOM/1/x}` and
  `${RANDOM^}` one, bash three; `RANDOM=7 cmd` and `export -n RANDOM` none, bash one; `local RANDOM` none, bash four. `RANDOM+=1` adds
  to the seed or the number the shell itself read last, not to one read in `x=$RANDOM cmd` or
  `RANDOM=7 cmd`.
- **A wrong seed** (`RANDOM=1+`) ends the line with bash's message, in `export`, `read` and `for` it is
  status 1; bash goes on. Under `set -u` an unset name in a seed is 0.
- **`SECONDS+=5`** adds to the count; in bash to the last number read, and as text (`75`) while none
  was. `SECONDS=2+3` is always 0; bash, once `$SECONDS` was read, evaluates it.
- **An exported `RANDOM`**: which number a program gets is not always bash's; an inherited
  `EPOCHSECONDS` is not passed on. `RANDOM=7 export RANDOM` leaves an ordinary variable, and
  `SECONDS+=5 cmd` gives `cmd` 5.
- **A refused `UID` under `set -e`**: a plain `UID=3` ends the line, as in bash; `UID=3 cmd`, a `for`,
  and a tested `export UID=3` or `read UID` (left of `||`, in an `if`) do not. bash always ends it.
- **A job of several commands that ends in `exec`** (`(echo s; exec node srv.cjs) & kill $!; wait $!`):
  the program is a child of the job, not the job: its `process.pid` is not `$!`, and `wait` gives 143
  where bash gives what the program's listener exits with. A lone `exec node srv.cjs &` is the job.
- **A job in a pipeline** reads `/dev/null`, not the pipe (`echo hi | { cat & } | cat`).
  `differs-job-stdin`.
- **`$(…)` drops NUL bytes** without bash's warning.
- **`cmd >> f 2>> f`** (two opens of one file) where the host guards writes asynchronously: each
  stream keeps its order, the two may interleave otherwise. `2>&1` keeps one order.
- **`X=$(false) < f`** keeps status 1 (bash 0).
- **A line refused at its first Enter** takes no here-document body: the lines after are commands, as
  after bash's own syntax error.
- **`$[1+2]`**, bash's old arithmetic, stays text. `differs-legacy-arithmetic`.
- **An empty `$( )`** keeps the status before it. `differs-empty-substitution`.
- **`! { …; } > nodir/x`**: 0, as of a simple command; bash skips the `!`.
  `differs-bang-compound-redirect`.
- **An expansion error ends the whole input** (`echo ${X:?no}⏎echo b`), and so does `UID=3`: bash ends that line of it and
  runs the next, and after `eval` the rest of the line. Under `set -e` an interactive bash ends at some
  of them; a terminal here keeps its session.
- **`$*` in a here-document** keeps the blanks of a parameter (`a  b`); bash makes them one.
- **Under an `IFS` of other characters** bash 5.3 joins and splits by its own internals: `$@` and `$*`
  in an operand (`${x+$@}`), operands in a here-document, `u=${@#p}`; rifty splits them as any value.
- **`"$u$@"`** with `u` empty and no parameters is an empty field; bash: none. `"$@${*%p}"` is one field
  with `$*` joined; bash splits it as `$@`.
- **`sh -c`: an empty quoted part beside split text** (`"$@"$x""`): dash may give one empty field more
  or less.
- **`sh -c`: `${y-~${u:-1}b}c`** with `y` set: dash loses its place after `~$` and prints `b` for `c`.
- **`${x:1?2:0}`**: the first `:` ends the offset, an error; bash counts `?`. `${x:(1?2:0)}` works.
- **`for ((…)) { …; }`**, braces for `do … done`: a syntax error.
- **`[[=a=]]`, `[[.a.]]`** in a pattern are plain members of the bracket.
- **`[[:alpha:]]`** holds no digit outside ASCII (`١`); glibc's does. `[[:alnum:]]` holds them.
- **An expansion left open in a here-document** (`${x:-don't}` in its body): a syntax error, nothing
  runs; bash fails that command and runs the next.
- **`sh -c`: part of a character**: dash's `?` is one byte, and rifty keeps values as characters, so
  `x=é; echo "${x%?}"` prints `�`, not the byte `c3`.
- **`<<E` or `0> f` alone** reads its words in a process of its own, as bash 5.3; 5.2 in the shell. `< ${u:?no}` alone: status 1 as 5.3; 5.2: 127.
- **`echo a | < nofile`**, a redirect alone as the last stage: 1; bash 0. `X=a export X > ${X:=b}`
  leaves `a`; bash `b`.
- **`sh -c`: `(cat) <<E`** with `${v:=f}` in the body sets `v` outside too; dash reads it in the
  subshell.
- **`${X:?}` and `set -u` errors at the terminal** give `$?` 127, as `bash -c`; an interactive bash 1.
- **A pattern of about 64,000 written or quoted characters** (`${x%"$long"}`): `SyntaxError: … too large`.
- **Backticks with `\"` inside `"${x:-…}"` and `$((…))`**: rifty drops the `\`; bash keeps it.
- **`${x,,}` of `İ`** stays `İ`; bash gives `i`.
- **A name holding an expression** (`x=y y=x; echo $((x))`) may nest 200 deep; bash 1024.
- **An fd above 2 stays in the shell**: `sh -c 'echo x >&3' 3>f` → `3: Bad file descriptor`; a
  program does not get it either. `sh-line-exit.test.ts` «declared differences».
- **A reader takes its whole input**: `{ head -n 1; cat; } < f` leaves nothing for `cat` (GNU `head`
  seeks back). Kill: commands read as they need, as a `node` in their place does.
- **A file without `#!`** (`./x`): bash runs it itself, as bash; rifty's sh does, as dash (`[[` is
  `not found`, `echo 'a\tb'` prints a tab), and a spawn does on Linux too.
- **`printf -- '- %s\n' a`** prints `--`: the end of options is read as the format, in the terminal, `sh` and `bash -c`.
- **`printf '\xff'`** writes the character's UTF-8 (`c3 bf`), not the byte; **`printf -v X new`**
  prints `-v` and sets nothing.
- **`> f/`** where `f` is a file writes it, 0 (bash `Is a directory`, 1); a file's mode (`0444`)
  refuses no write.
- **`exec name` at the terminal** finds rifty's own command before `PATH` (`PATH=/none; exec echo x`
  prints `x`, a `./uname` first on `PATH` is passed over), as a typed `name` does; bash's `exec`
  reads `PATH` alone. A sh file's and a `sh -c` line's `exec` does too.
- **`exec 2>&-; { exec 2>h; } >&f`** (`&>f` too): bash, its fd 2 closed before, keeps the inner `exec`'s;
  rifty closes it again, as both do for `>f 2>&1`.

Found in review of #2335, probe on main `bbd24cd9be` against bash 5.3.9; terminal, `bash -c` and a file alike unless named:

- **`~` after `=` in a `for` list or a `case` word** stays text: `for i in x=~` gives `x=~`, `case x=~ in x=$HOME)`
  takes another arm; bash reads it as in `echo x=~`, which rifty does (`runner.ts` passes `tilde` for a simple
  command's words, `Expansion.words` of `for` and `Expansion.text` of `case` get none).
- **`!` before `&&` or `||`** (`! || echo a`) is a negated empty command: rifty runs `echo a`, `! && echo a` gives 1;
  bash: `syntax error near unexpected token`, 2. `script-syntax.ts` `pipeline()` counts `&&`, `||` among the ends of
  a lone `!`; bash a newline, `;` or the end only.
- **A syntax error inside `$(…)`** in `bash -c`: 2; bash 5.3.9 127 (a file: 2 both). `x=$(fi)`: bash adds
  `` while looking for matching `)' ``. `shell.ts` gives every syntax error 2.
- **An error in an EXIT action** (`set -u` and `$nope`, `${x:?no}`): the status is 1 in a file, 127 in `bash -c`;
  bash keeps the one EXIT began with (`(exit 3)` → 3). In a file's action `$BASH_SOURCE`, `${BASH_SOURCE[0]}` are
  empty (bash: the file; a function the action calls has it), unbound under `set -u`. `traps.ts` lets the action's
  `Exit` through; `runner.ts` `place` reads the action's own source, which has no file.
