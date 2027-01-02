---
area: shell
status: draft
title: "Bash indexed arrays, `=~` with `BASH_REMATCH`, `read -a` and `declare -a` run as bash's"
created: 2027-01-02
why: "`files=(src/*.ts)`, `[[ $v =~ ^v([0-9]+) ]]` and `read -a` in a project's bash script stop it with NotImplementedError; the array core sits finished on a sample branch"
sources: [docs/public/compat/shell.md, closed PR #2091, review of #2335, bash 5.3.9]
code: [packages/shell/src/word-syntax.ts, packages/shell/src/expansion.ts, packages/shell/src/arithmetic.ts, packages/shell/src/shell-state.ts, packages/shell/src/test-expression.ts]
---

## Context

Probe on main `bbd24cd9be` against bash 5.3.9 (`--norc --noprofile`; the terminal's row `-i`), at the terminal,
in `bash -c` and in a bash file alike:

| Line | bash | rifty |
|---|---|---|
| `a=(x y); echo "${a[1]}" ${#a[@]}` | `y 2` | `shell.array`, before anything runs |
| `[[ v12 =~ ^v([0-9]+) ]] && echo "${BASH_REMATCH[1]}"` | `12` | `shell.conditional-regex` |
| `read -a w <<< "p q"; echo "${w[1]}"` | `q` | `shell.builtin-option` (`read -a`) |
| `declare -a a=(1 2)`; `f() { local a=(1 2); }; f` | 0 | `shell.array` |
| `echo ran > made; test -v "a[0]"` | 1 | `shell.test` when reached: `made` is written, a `bash -lc`'s profile has run |

`#2091` did all of it and was cut in four: A (`[[ … ]]`, `OSTYPE`) merged as #2335; B, C, D are not PRs (the user's
decision, 2027-01-02). Source of all four: `origin/t3/bash-arrays`, head `cfaf63f504`.

## Slice B — indexed arrays: done, no PR

Sample branch `origin/t3/bash-indexed-arrays`, head `5b6f83eb9e`, on `6377e8afa6` (a head of #2335 before its
last rounds): `4290db5848` red rows against recorded bash 5.3.9 three ways, `18d4676384` arrays,
`5b6f83eb9e` bash's own names in an array form refused where rifty lacks bash's value.

- Gives: `a=(…)`, `a+=(…)` (globs, braces, `~`, `[i]=x`, `[i]+=x`), `a[i]=x`, `a[i]+=x`, sparse and negative
  indexes, subscripts with blanks, quotes, expansions, `a[b[0]]`; `${a[i]}`, `${a[@]}`, `${a[*]}` with `IFS`,
  `${#a[@]}`, `${#a[i]}`, `${!a[@]}`, slices, the `${a[i]…}` operators; arithmetic on elements
  (`((a[i]++))`, `for ((…))`); `unset 'a[i]'`, `[[ -v a[i] ]]`; bash's diagnostics and which are fatal
  under `set -e`, `set -u` order, `set -x`; a subshell copies on first write, a job at once; none exported.
- Still refused by name: `declare`, `local a=(…)`, `read -a`, `mapfile`, `export`/`readonly a=(…)`,
  `${a[i]:=x}`, `${!a[i]}`, `${a[@]@Q}`, `a[@]=x`, associative arrays; every array form of bash's own arrays
  (`GROUPS`, `BASH_SOURCE` past `[0]`, `PIPESTATUS` …), of computed names (`RANDOM`, `LINENO` …) and of names
  rifty lacks (`PPID`, at the terminal `PS1` …) — lists from live `bash` and `bash -i` 5.3.9 `compgen`.
- Size: 15 source files +783/−149 (net: `expansion.ts` +196, `arithmetic.ts` +89, `shell-state.ts` +85; new
  `runner-parts.ts` 91 taking `case` and array writes for the 800-line limit); `bash-arrays.test.ts`
  (1 155 rows), `_bash-three-ways.ts`, fixture `fixtures/bash/arrays/linux.json` (3 856 lines). On main
  `script-syntax.ts` would be 798 of 800. Toolchain start set and runner, gzip: −2 B against A (an earlier head).
- Measure (round 9, on its base): a generated matrix of 28 725 rows against live bash 5.3.9 — 6 array states ×
  forms × subscripts × `set -u/-e/-x`, `IFS` × three ways, and bash's own names × 19 array forms. Undeclared
  silent: 0. Declared silent 40: a syntax error inside `a=(…)` typed (24; thrown, status 1 as bash), one on the
  second input line (12; compat «Syntax errors»), bash 5.3.9's own slip with `IFS=` and `${a[@]#?}` (4; rows
  `BASH_SLIP`). #2091's older corpus of 2 342 runs: «main as bash, branch not» 0.
- Left before a PR: (1) rebase on main — conflicts in `arithmetic.ts`, `expansion.ts`, `word-syntax.ts` and
  compat (`shell-state.ts`, `bash-condition.ts`, `shell.ts` changed on both sides too), where #2335's review changed meaning (`a [0]`, `keptByBash`,
  the signature of `Expansion.lacks`): keep #2335's; (2) the matrix and the arithmetic «B = A» rows again on the
  final head, loud on main never silent; (3) `pnpm test:client-bundles`, main against the head; (4) PR text: was →
  now of changed rows (`multi-line-input` −8 refusals, `_bash-fixture` `gap-array*`, `differs-spaced-subscript` →
  `array-spaced-subscript`, `shell-session`, `bash-program` `x=(a)` → `x=("$BASH_VERSINFO")`,
  `bash-conditionals` element rows); the branch's doc edits (compat row «Bash indexed arrays», `bash-program.md`,
  `parameter-expansion.md`, `bash-line-differences.md`) redone on main's text; this file shrinks to C and D.

## Slice C — after B, not started

`=~` and `BASH_REMATCH` (B refuses `BASH_REMATCH` among bash's own arrays: lift it), `read -a`, `declare -a` (other
`declare` forms stay refused; `declare -A` then refused as `shell.builtin-option`, named in the changelog),
`local a=(…)`, `local -a`; `declare` diagnostics signed `declare:` (#2091 signed `local:`). From #2091:
`commands/_regex-match.ts` `captureMatch`, `commands/_posix-regex.ts` captures, `read-fields.ts`,
`builtin-options.ts`, `line-builtins.ts`, `expansion.ts` `arguments()`; e2e `tests/browser-unit/bash-arrays.spec.ts`
and `tests/no-coi/bash-arrays.spec.ts` (an npm build passing arrays to node) need all of C.

## Slice D — `test -v` of an element or a computed name, after B

`test -v 'a[0]'` and `[ -v 'a[0]' ]`: `shell.test` today (`test-expression.ts` `-v`). A computed name of bash's own
(`p=PPID; [ -v "$p" ]`) is silently unset in `bash -c` and a file (`bash-line-differences.md`): the written name is
checked at parse only (`script-syntax.ts` `checkBash`); #2335 made `[[ -v "$p" ]]` loud, `[ -v "$p" ]` not. Needs B
(elements) and the name lists (`bash-program.ts` `unknownBashVariable`). Small.
