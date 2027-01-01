#!/bin/bash
# A13, the host's git: `stash drop` of the only entry held by strace for 3 s at its unlink of logs/refs/stash;
# meanwhile another process runs `stash push`. With TMPDIR set: bash <this file>
[ -n "$TMPDIR" ] && dir=$(mktemp -d "$TMPDIR/a13-git-XXXXXX") && cd "$dir" || exit 1
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_CEILING_DIRECTORIES=$dir HOME=$dir LC_ALL=C
export GIT_AUTHOR_NAME=T GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=T GIT_COMMITTER_EMAIL=t@example.com
git --version
git init -q -b main r && cd r || exit 1
echo base | tee f > g
git add . && git commit -qm base
echo 'first stash' > f
git stash push -q
strace -qq -o ../trace -P .git/logs/refs/stash -e trace=unlink -e inject=unlink:delay_enter=3000000 \
  git stash drop 2> ../strace-says &
sleep 1
echo 'second stash' > g
git stash push 2>&1
echo "[in the window] push: $? | drop still running: $(jobs -r | grep -c .)"
wait $!
echo "drop: $? | list after: [$(git stash list)] | g on disk: $(cat g)"
cat ../trace
