set -u
mkdir -p profile
W=$PWD; M=$W/npm-measure; T=$(mktemp -d); export W TMPDIR=$T OUT=$T/out.jsonl
tar -xzf tools/node-parity-runner/fixtures/npm/vendor/npm-11.21.3.tgz -C $T; export NPM_JS=$T/package/bin/npm-cli.js
cp -r $RUNNER_TEMP/dist-before $T/dist-before; cp -r apps/playground/dist $T/dist-after
for v in before after; do
  sed -i 's/npmImageMode:"fallback"/npmImageMode:"replace"/' $T/dist-$v/assets/playground-workbench-host-*.js
  grep -c 'npmImageMode:"replace"' $T/dist-$v/assets/playground-workbench-host-*.js || exit 1
done
node $M/proxy.mjs $T/cache &
export RIFTY_REGISTRY=live RIFTY_REGISTRY_UPSTREAM=http://127.0.0.1:5861/
cd apps/playground
RIFTY_PLAYGROUND_PORT=5863 npx vite preview --outDir $T/dist-before &
RIFTY_PLAYGROUND_PORT=5864 npx vite preview --outDir $T/dist-after &
for i in $(seq 60); do curl -sfo /dev/null http://localhost:5863/ && curl -sfo /dev/null http://localhost:5864/ && break; sleep 1; done
# Fill the registry cache, then time in turns.
OUT=$T/fill.jsonl SIDES=node node $M/measure.mjs
VARIANT=before OUT=$T/fill.jsonl SIDES=original node $M/measure.mjs
for round in 1 2 3; do for v in before after; do VARIANT=$v SIDES=original node $M/measure.mjs; done; done
cp $T/out.jsonl $W/profile/
kill $(jobs -p)
