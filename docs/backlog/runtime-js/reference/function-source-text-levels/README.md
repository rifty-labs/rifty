# A module function's text run again, one level further: Node, main, #2336

For `../../import-in-function-source-text.md` §Tried in #2336. Node v24.16.0; main `cf3d1134e3` (the loader is the same on
`6221840470`); #2336 head `e1c737bfc1`, branch `t3/fix-f18-function-source-text`; Chromium 148, COI.

`levels.mts` writes 4690 cells: 5 forms of `f` (arrow, async, function, class, closure) × what is inside it (`import()` and
`eval`/`Function` around it) × `./d.mjs`, `node:path`, a `data:` URL × 7 uses of `String(f)` (itself, direct `eval`, `eval`
of a variable, `new Function`, `(0, eval)`, `vm.runInThisContext`, `eval` twice) × ES module and CommonJS. A cell is the
value, the error, or `pending` after 4 s.

```bash
here=docs/backlog/runtime-js/reference/function-source-text-levels    # from the root of an installed tree
out=$(mktemp -d); node_modules/.bin/tsx $here/levels.mts $out/jobs.json
# Node: the job's files in a folder, `node main.cjs`
mkdir -p $out/node $out/lv && node -e 'const fs=require("fs"),[j,d]=process.argv.slice(1);for(const [f,t] of Object.entries(JSON.parse(fs.readFileSync(j)).levels))fs.writeFileSync(d+"/"+f,t)' $out/jobs.json $out/lv
(cd $out/lv && node main.cjs > $out/node/levels.txt)
# rifty in Chromium, once a tree: base = main, head = the change, old = a second tree to set beside it
cp $here/run.probe.ts tests/browser-unit/zz-f18-levels.spec.ts
mkdir -p $out/base && F18_JOBS=$out/jobs.json F18_DIR=$out/base pnpm test:browser-unit zz-f18-levels; rm tests/browser-unit/zz-f18-levels.spec.ts
python3 $here/levels-cmp.py $out    # reads $out/{node,base,head,old}/levels.txt
```

`levels.txt` is its answer for main (base), `e1c737bfc1` (head) and `5363abe614` (old, the change before main was merged
in): `same`, `fixed` (head = Node, base not), `WORSE` (base = Node, head not), `bothSame`, `changedBoth`; then one example of
each kind of `WORSE` cell. `loud.case.ts` is one of them alone, a parity case: `pnpm test:parity loud $here` (main: as Node).
