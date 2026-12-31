# A `.bin` launcher's target: Node, main, two repairs

`runNodeEntry({ bin: true })` over Memory VFS, a launcher file `import('<target>')`; Node v24.16.0 over npm's link with the
same target. 10 preloads × 3 cwds × 22 targets = 660 rows, 2026-12-31, main `7b613412fa` (its column the same on `2a6e0b8336`). Files named like the targets stand
where each cwd would find them (`FOREIGN`).

```sh
cd <copy of this directory outside a checkout>
node node.mjs "$PWD/root"                    # node.json
<rifty>/node_modules/.bin/tsx rifty.mts <main tree> main   # main.json
<rifty>/node_modules/.bin/tsx rifty.mts <changed tree> head # head.json
node compare.mjs [v]                         # v: rows that differ from Node on both too
```

Compared: which file ran and with what, or that none did. An error's code and text are printed (`TEXT`), not counted.

| tree | as Node on both | better than main | worse than main | differ from Node on both | another file run |
| --- | --- | --- | --- | --- | --- |
| main | 450 | | | 210 | 72 |
| target made absolute from the launcher (`../x`, `./x`; a bare name as written) | 447 | 186 | 3 | 24 | 0 |

Another file on main, by preload: `_load`, `runMain`, `_resolveFilename` replaced 16 each; `--import` 12; the wrapper written by
`-r` beside `--import` 12.

The 3 worse: `../w/x/../cli.js`, `x` not there, from `proj/deep/er` under a replaced `_load`, `runMain`, `_resolveFilename`:
the path is normalized and `w/cli.js` runs, as from every cwd without a preload on main; Node's link does not resolve. On main
that cwd happens to hold no such file, from the other two another file runs.
