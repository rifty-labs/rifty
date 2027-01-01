# A replaced `Module.runMain` beside `--import`: Node, main, a sketch

`node -r <replaces runMain> --import <preload> <main>`, a kernel-Worker child against Node v24.16.0, 48 rows, 2027-01-01, main
`92dbdeac68`. Rows picked by hand, not a full list. Compared: exit, stdout, the error and its code.

```sh
umask 022
D=docs/backlog/runtime-js/reference
node_modules/.bin/tsx $D/replaced-run-main-under-import/probe.mts <tree> main.json   # <tree>: a checkout with its packages installed
node $D/directory-main-before-preloads/compare.mjs main.json sketch.json             # results.txt
```

- 42 rows: `none` (calls nothing of Node's), `silent` and `wrap` (call Node's `runMain`, `wrap` prints its argument), `load` (calls
  `Module._load`) × a printing and a silent preload × `bad`, `nested`, `good`, `f.js`, `m.mjs`, `absent.js`; `wrap` with the printing
  one only.
- 6 rows: `silent`, a preload that moves or removes the main's link, puts a file ahead of it, changes, breaks or removes the
  directory's `package.json`.

| tree | as Node | worse than main |
| --- | --- | --- |
| main | 26 | |
| `sketch.diff` on main | 42 | 0 |

`sketch.diff`: with a replaced `runMain`, `runNodeEntry` neither looks for the main nor runs the `--import` modules; Node's own
`runMain`, where the replacement calls it, does both. A `.bin` launcher's relative target is made absolute, which the search did
before. **Not run on the whole parity suite.** The 6 rows left: `bad` and `nested` under `silent` and `wrap`, where the error is
`ERR_UNSUPPORTED_DIR_IMPORT` as on main (`directory-main-before-preloads`).
