# A name two `export *` dispute: Node, main, two tries

For `../../esm-module-job-graph-parity.md` residual 3. Node v24.16.0 on Linux, 2027-01-01; main is `6547174043`.

```sh
here=docs/backlog/runtime-js/reference/esm-star-conflict-order    # from the root of an installed tree
node_modules/.bin/tsx $here/compare.mts                           # programs.mjs: name | loads | Node | this tree
# random graphs of sixteen seeds, loads in turn; then the same graphs, some loads at once
node_modules/.bin/tsx $here/compare.mts 201 202 203 204 {301..312} --main <installed tree of main>
node_modules/.bin/tsx $here/compare.mts 201 202 203 204 {301..312} --main <installed tree of main> --at-once
```

Run them in the tree of a fix (copy this folder there if it lacks it). `--deep` puts the dispute further down, `--count` is
programs a seed (300). Listed, and exit 1: a load Node and main answer alike and this tree does not. `repeated` are such loads of a
module whose link had failed before, which Node does not link again (residual 4). Node runs twice; a load it answers in two ways is
`unsteady` and not compared (none so far).

| | `broken`, in turn | `broken`, at once | `repeated` | as Node (main 23793 / 23650) |
|---|---|---|---|---|
| `b32cf15284` | 147 | 250 | 6 / 11 | 25093 / 24741 |
| `5158fb8511` | 0 | 117 | 11 / 29 | 25631 / 25207 |

Of 26405 loads each. Both are commits of PR #2294 (not merged), branch `t3/fix-f17-star-export-conflict-after-side-effect`.
`programs.mjs` names the programs each broke, `try 1` and `try 2`. Two more, with `--deep`, seeds 301 and 309: a circle of
`export *` after a failed import, where main agrees with Node by chance (without the failed import it does not).

Time of late importers, `import { a, b }` each, from a barrel of 2000 `export *` a side-effect import had linked; Node host, medians,
the machine shared:

| | 1000 in one graph | 1000 `import()`s |
|---|---|---|
| the stars asked for every name (a form between the two tries) | main 208 ms, try 1286 ms | 5.0 s, 6.8 s |
| for the disputed ones alone (`5158fb8511`) | main 108 ms, try 94 ms | 1.9 s, 1.8 s |
