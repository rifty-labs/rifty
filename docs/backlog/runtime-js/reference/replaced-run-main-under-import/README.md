# A replaced `Module.runMain` beside `--import`: Node, main, two repairs

`node -r <replaces runMain> --import <preload> <main>`, a kernel-Worker child against Node v24.16.0, 48 rows, 2027-01-01, main
`92dbdeac68`. Compared: exit, stdout, the error and its code.

```sh
node_modules/.bin/tsx docs/backlog/runtime-js/reference/replaced-run-main-under-import/probe.mts <tree> <out.json>   # umask 022
node docs/backlog/runtime-js/reference/replaced-run-main-under-import/compare.mjs main.json <out.json>
```

- 42 rows: `none` (calls nothing of Node's), `silent` and `wrap` (call Node's `runMain`, `wrap` prints its argument), `load` (calls
  `Module._load`) × a printing and a silent preload × `bad`, `nested`, `good`, `f.js`, `m.mjs`, `absent.js`; `wrap` with the printing
  one only.
- 6 rows: `silent`, a preload that moves or removes the main's link, puts a file ahead of it, changes, breaks or removes the
  directory's `package.json`.

| tree | as Node | worse than main |
| --- | --- | --- |
| main | 26 | |
| PR #2266 | 29 | 2 |
| `variant-b.diff` on PR #2266 | 42 | 0 |

`variant-b.diff`: with a replaced `runMain`, `runNodeEntry` neither looks for the main nor runs the `--import` modules; Node's own
`runMain`, where the replacement calls it, does both. A `.bin` launcher's relative target is made absolute, which the search did
before. **Not run on the whole parity suite.** Its 6 rows left: `bad` and `nested` under `silent` and `wrap`, reported as
`ERR_UNSUPPORTED_DIR_IMPORT` (`esmMainOf`, `module-loader/main-routing.ts`); PR #2266 alone has the error's code right there.
