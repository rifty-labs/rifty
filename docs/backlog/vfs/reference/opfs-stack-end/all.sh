#!/bin/bash
# all.sh <out dir> <tree>...: "the session is dead", first calls on cold code and 34 cases on code that ran; two processes at a time. A tree: a checkout
# of packages/vfs. Sums: python3 sum.py <out dir>
HERE=$(cd "$(dirname "$0")" && pwd); O=$1; shift; mkdir -p "$O/out"; export HERE O
one() { TREE=$1 timeout 200 node --no-warnings --experimental-transform-types "$HERE/session.mjs" $2 $3 $4 $5 2>/dev/null > "$O/out/$(basename "$1")-$2-$3-$4-$5.txt"; }; export -f one
{ for t in "$@"; do for l in files replica; do for c in first firstdir; do echo "$t" cold $l $c 0; done; done; for w in 1 200; do for c in write overwrite mkdir rmfile rmtree renamefile renamedir; do echo "$t" seeded files $c $w; echo "$t" seeded replica $c $w; done; for c in chmod utimes symlink; do echo "$t" seeded replica $c $w; done; done; done; } | xargs -P 2 -L 1 bash -c 'one $0 $1 $2 $3 $4'
