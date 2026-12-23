set -u
mkdir -p profile
W=$PWD; M=$W/npm-measure; T=$(mktemp -d); export W TMPDIR=$T OUT=$T/out.jsonl
tar -xzf tools/node-parity-runner/fixtures/npm/vendor/npm-11.21.3.tgz -C $T; export NPM_JS=$T/package/bin/npm-cli.js
cp -r apps/playground/dist $T/dist-original
sed -i 's/npmImageMode:"fallback"/npmImageMode:"replace"/' $T/dist-original/assets/playground-workbench-host-*.js
grep -c 'npmImageMode:"replace"' $T/dist-original/assets/playground-workbench-host-*.js || exit 1
node $M/proxy.mjs $T/cache &
export RIFTY_REGISTRY=live RIFTY_REGISTRY_UPSTREAM=http://127.0.0.1:5861/
cd apps/playground
RIFTY_PLAYGROUND_PORT=5863 npx vite preview --outDir $W/apps/playground/dist &
RIFTY_PLAYGROUND_PORT=5864 npx vite preview --outDir $T/dist-original &
for i in $(seq 60); do curl -sfo /dev/null http://localhost:5863/ && curl -sfo /dev/null http://localhost:5864/ && break; sleep 1; done
# Fill the registry cache, then time.
OUT=$T/fill.jsonl SIDES=node node $M/measure.mjs
OUT=$T/fill.jsonl SIDES=ours ROUNDS=1 node $M/measure.mjs
echo ===== TIMES; ROUNDS=${ROUNDS:-3} node $M/measure.mjs
echo ===== SCRIPTS; SCRIPTS=1 SIDES=node,original node $M/measure.mjs
echo ===== PROFILE; mkdir -p $W/profile; PROF=$W/profile SIDES=ours,original node $M/measure.mjs
cp $W/apps/playground/dist/assets/*.js $W/apps/playground/dist/assets/*.map $W/profile/ 2>/dev/null; cp $T/out.jsonl $W/profile/
kill $(jobs -p)
