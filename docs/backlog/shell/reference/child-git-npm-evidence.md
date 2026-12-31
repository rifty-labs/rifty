# git and npm from a program: what tools call, what rifty answers

2026-12-23. Oracle: Node 24.16.0, git 2.53.0, npm 11.21.3 on Linux. rifty: main `a20582437`,
Chromium, COI Workbench with the npm image. One program made 126 calls on both sides; husky 9.1.7,
simple-git 3.36.0 and lint-staged 16.4.0 ran as published. Git calls were recorded by a wrapper on
`PATH` that logged argv and ran the real git.

## Starting a command

`ok` = Node's status and output. Commands: git (`status --porcelain`), npm (`--version`), `ls`,
`node -p`, `node file`, `sh file`, `./file` (`#!/usr/bin/env node`).

| Form | git | npm | ls | node -p | node file | sh file | ./file |
|---|---|---|---|---|---|---|---|
| `exec`, `spawn` with `shell: true` | `git: no filesystem`, 128 | ok | ok | ok | ok | ok | ok |
| `execFile`, `spawn` | `child_process.spawn.shell-command` | ok | same refusal | ok | ok | ok | ok |
| `spawnSync`, `stdio: 'inherit'` | refusal | ok | refusal | refusal | ok | refusal | ok |
| `spawnSync` with pipes or `shell: true` | refusal | refusal | refusal | refusal | refusal | refusal | refusal |
| `execFileSync` | refusal | refusal | refusal | refusal | refusal | refusal | refusal |
| `execSync` | EUNSUPPORTED | EUNSUPPORTED | EUNSUPPORTED | ENOENT | ok | EUNSUPPORTED | EUNSUPPORTED |

`npm run` with git in the script gave `git: no filesystem` too. `execSync` with
`stdio: 'ignore'` returned the output; Node returns `null`. ADR-0595 closed
the git and `ls` cells (§2) and the synchronous rows (§6).

## Synchronous lines in published tools (tarballs read)

| Tool | Calls |
|---|---|
| husky 9.1.7 | `spawnSync('git', ['config', 'core.hooksPath', …])`, pipes, reads status and stderr |
| husky 8.0.3 | `spawnSync('git', …, { stdio: 'inherit' })`: `rev-parse`, `config core.hooksPath` |
| create-next-app 16.5.3 | `execSync`: `git --version`, `rev-parse --is-inside-work-tree`, `config init.defaultBranch`, `init`, `checkout -b main`, `add -A`, `commit -m "…"` with `stdio: 'ignore'`; `npm config get https-proxy` |
| create-expo 3.8.0, create-react-app 5.1.0 | `execSync`: `npm config get https-proxy`, `npm --version`, `npm view … version`; cross-spawn `sync('npm', ['config', 'list'])` |
| nx 22.7.12 | `execSync`/`execFileSync`: `git rev-parse HEAD`, `remote get-url`, `ls-files -z`, `commit --no-verify -F -` with `input`; `npm view nx@latest version`; one line with an operator: `git log … -- nx.json \| tail -1` |
| next 16.5.3 | `spawnSync` git; `execSync('npm config get https-proxy')`, `yarn --version` |

Asynchronous only: simple-git, lint-staged (tinyexec), changesets, np, semantic-release, release-it.

## git verbs the tools call

| Call | rifty |
|---|---|
| `--version`, `version --build-options`, `-c key=value <verb>`, `ls-files …`, `symbolic-ref`, `rev-list`, `show-ref` | `is not a git command`, 1 (2026-12-30: `symbolic-ref`, `rev-list` answered; `show-ref`: `is not implemented in rifty`, 128) |
| `log -1`, `log --pretty=format:…`, `diff --stat`, `--raw`, `--diff-filter=…`, `tag -l`, `config --null --show-origin --get-all` | named refusal, 128 |
| `status -z` | **status 0, the text for people** |
| `status --porcelain -b -u --null` | **status 0, `-b` and `--null` ignored** |
| `branch --show-current` | **status 0, `* main` (git: `main`)** |
| `status --porcelain` with a space in a name | **status 0, `A  a b`** (git: `A  "a b"`) |
| `branch -v -a` | **status 0, `* main`: no commit, no subject** |

simple-git: `status()` = `status --porcelain -b -u --null`; `revparse`, `log()` = `log
--pretty=format:… %H %aI %s %D %b %aN %aE`, `commit()` = `-c core.abbrev=40 commit -m`, `branch()` =
`branch -v -a`, `diffSummary()` = `diff --stat=4096`, `getConfig()`, `tags()`, `version()`.
lint-staged, every call after `-c submodule.recurse=false`: `version --build-options`; `rev-parse
--show-cdup --show-toplevel --absolute-git-dir`; `log -1`; `ls-files -z --full-name -t --cached
--others --exclude-standard -- <globs>`; `diff --diff-filter=ACMR --staged --raw -z`; `ls-files
--deleted`; `status -z`; `stash create`; `rev-parse --short <oid>`; `stash store --quiet --message …
<oid>`; `add -- <absolute path>`; `diff --diff-filter=ACMR --staged --name-only -z`; `stash list
--format="%h %s" -z`; `stash drop --quiet 0`.

## husky 9.1.7 hook scripts

`npm install` runs `prepare`; husky sets `core.hooksPath` to `.husky/_` and writes there, for each
hook, the stub below, and `h`. The user's script is `.husky/pre-commit`. rifty's sh runs all three
when the stub is started; `git commit` starts none (`shell/git-hooks-do-not-run`).

`.husky/_/pre-commit`:

```sh
#!/usr/bin/env sh
. "$(dirname "$0")/h"
```

`.husky/_/h`:

```sh
#!/usr/bin/env sh
[ "$HUSKY" = "2" ] && set -x
n=$(basename "$0")
s=$(dirname "$(dirname "$0")")/$n

[ ! -f "$s" ] && exit 0

if [ -f "$HOME/.huskyrc" ]; then
	echo "husky - '~/.huskyrc' is DEPRECATED, please move your code to ~/.config/husky/init.sh"
fi
i="${XDG_CONFIG_HOME:-$HOME/.config}/husky/init.sh"
[ -f "$i" ] && . "$i"

[ "${HUSKY-}" = "0" ] && exit 0

export PATH="node_modules/.bin:$PATH"
sh -e "$s" "$@"
c=$?

[ $c != 0 ] && echo "husky - $n script failed (code $c)"
[ $c = 127 ] && echo "husky - command not found in PATH=$PATH"
exit $c
```
