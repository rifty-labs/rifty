#!/bin/bash
# A13, the host's git: `stash drop` of the only entry held by strace for 3 s, meanwhile another process runs
# `stash push`. Held at the unlink of logs/refs/stash, as in a13.mts; then between the two locks of refs/stash,
# at the 12th open of it (counted on git 2.53.0). With TMPDIR set: bash <this file>
[ -n "$TMPDIR" ] && dir=$(mktemp -d "$TMPDIR/a13-git-XXXXXX") && cd "$dir" || exit 1
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_CEILING_DIRECTORIES=$dir HOME=$dir LC_ALL=C
export GIT_AUTHOR_NAME=T GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=T GIT_COMMITTER_EMAIL=t@example.com
git --version
held() { # <name> <file> <call> [<which>]
  echo
  echo "== drop held at $3 of $2 ${4:-}"
  git init -q -b main "$dir/$1" && cd "$dir/$1" || exit 1
  echo base | tee f > g
  git add . && git commit -qm base
  echo 'first stash' > f
  git stash push -q
  strace -qq -o ../trace -P "$2" -e trace="$3" -e inject="$3:delay_enter=3000000${4:+:when=$4}" \
    git stash drop 2> ../strace-says &
  sleep 1
  echo 'second stash' > g
  git stash push 2>&1
  push=$?
  echo "[in the window] push: $push | drop still running: $(jobs -r | grep -c .) | list: $(git stash list | grep -c .)"
  pushed=$(git rev-parse -q --verify refs/stash)
  wait $!
  echo "drop: $? | list after: [$(git stash list)] | g on disk: $(cat g)"
  [ "$push" != 0 ] || echo "pushed, by its id: $(git log -1 --format='%H %s' "$pushed")"
  grep DELAYED ../trace
}
held unlink .git/logs/refs/stash unlink
held gap .git/refs/stash openat 12
