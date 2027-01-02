#!/bin/bash
# PACKAGES=<name@version,...> TMPDIR=<set> bash <this>: the calls of `works.spec.ts` on real Node, each package installed
# without its scripts in a directory of its own.
set -u
test -n "$TMPDIR" || exit 1
CALLS=$(cd "$(dirname "$0")" && pwd)/calls
T=$(mktemp -d "$TMPDIR/works.XXXXXX")
one() {
  name=${1%@*}
  dir=$T/$(echo "$1" | tr '/@' '__')
  mkdir -p "$dir"
  cp "$CALLS/$(echo "${name#@}" | tr '/' '-').cjs" "$dir/works.cjs"
  cd "$dir" || exit 1
  echo '{"name":"app","version":"1.0.0"}' > package.json
  npm_config_cache=$T/cache npm_config_userconfig=/dev/null \
    npm install --ignore-scripts --no-audit --no-fund "$1" > install.log 2>&1
  said=$(timeout 40 node works.cjs 2>&1)
  code=$?
  echo "$1 | node works.cjs: exit $code, $(echo "$said" | grep -m1 -E 'WORKS|Error' | cut -c1-160)"
}
export -f one
export CALLS T
echo "Node $(node --version)"
lines=$(echo "$PACKAGES" | tr ',' '\n' | xargs -P 4 -I{} bash -c 'one {}' | sort)
echo "$lines"
echo "one call of each package works: $(echo "$lines" | grep -c 'exit 0, WORKS') of $(echo "$lines" | wc -l)"
rm -rf "$T"
