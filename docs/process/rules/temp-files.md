# Temp files of a worktree

`TMPDIR` is already set in every bash command of a T3 agent: `~/.cache/agent-tmp/<worktree>-<random>`, one folder per
worktree, shared by the threads and delegates working in it. Do not export it yourself, do not write to `/tmp/...`:
`mktemp` and `"$TMPDIR/<name>"` are enough. The mechanism is the machine's, for all projects, not rifty's:
`~/.config/agent-tmp/README.md`.

- Never inside a checkout: there `npm prefix` names rifty and `require.resolve` finds rifty's packages, so an install or
  a comparison with Node lies.
- `TMPDIR` empty (a machine without the mechanism) → `export TMPDIR="$(mktemp -d ~/.cache/rifty-tmp-XXXXXX)"`; delete it
  yourself.
- It is disposable: deleted once the worktree itself is gone, without asking. Files git ignores go with it.
- What someone will read later never lives there. A number, log or report you cite → the PR text or
  the item's `docs/backlog/**/reference/`; else the place your brief names.
- A second copy of rifty: `git worktree add "$TMPDIR/<name>"`, never `git clone`; `git worktree remove` it when done.
  Uncommitted edits, a lock, an unfinished operation or a commit on no branch of rifty keep the whole folder on disk
  until someone clears it. So does any repository of its own (`git init`, a clone), even a clean one: delete it yourself.
  A stash does not: it lives in the main repository.
- A thread in the main checkout has a folder of its own, by thread. Nothing deletes it: clean up after yourself.
- A command that needs plain `/tmp`: `TMPDIR=/tmp <command>`. Not `env -u TMPDIR`: a child bash sets it again.
