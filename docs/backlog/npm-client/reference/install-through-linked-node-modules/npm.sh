#!/bin/bash
# npm over the same two links: `bash npm.sh <npm-cli.js>`, in a new empty temporary directory; no registry is asked.
set -eu
npm=$1; dir=$(mktemp -d); cd "$dir"; mkdir dep
echo '{"name":"dep","version":"1.0.0"}' > dep/package.json
tar czf dep-1.0.0.tgz --transform 's,^dep,package,' dep/package.json
export HOME=$dir npm_config_cache=$dir/cache npm_config_audit=false npm_config_fund=false
export npm_config_update_notifier=false npm_config_registry=http://127.0.0.1:9/
echo "node $(node --version), npm $(node "$npm" --version)"
for to in tree empty; do
  mkdir -p "$to/real"; cd "$to"
  echo '{"name":"a","version":"1.0.0","dependencies":{"dep":"file:../dep-1.0.0.tgz"}}' > package.json
  if [ $to = tree ]; then mkdir real/mine; fi
  ln -s real node_modules
  echo "node_modules is a link to real ($to)"
  node "$npm" install 2>&1 | sed "s#$dir#<tmp>#g"; echo "exit ${PIPESTATUS[0]}"
  echo "node_modules: $([ -L node_modules ] && echo a link || echo a directory), $(ls node_modules); real: $(ls real)"
  cd ..
done
