# A name two `export *` dispute: Node, main, two tries

For `../../esm-module-job-graph-parity.md` residual 3. Node v24.16.0 on Linux, 2027-01-01; main is `6547174043`.

```bash
here=docs/backlog/runtime-js/reference/esm-star-conflict-order    # from the root of an installed tree
node_modules/.bin/tsx $here/compare.mts                           # programs.mjs: name | loads | Node | this tree
# random graphs of sixteen seeds, loads in turn; then the same graphs, some loads at once
node_modules/.bin/tsx $here/compare.mts 201 202 203 204 {301..312} --main <installed tree of main>
node_modules/.bin/tsx $here/compare.mts 201 202 203 204 {301..312} --main <installed tree of main> --at-once
```

`node_modules/.bin/tsx $here/neighbours.mts [<tree>]`: rows beside residual 3 that `programs.mjs` cannot write (an entry module,
a CommonJS cycle, loads around a failed one), `row | Node | rifty`; on main `378cd93797` each differs from Node, but the timer row:
three refuse what Node loads (residual 3), the others run what Node refuses or give another error.

Run them in the tree of a fix (copy this folder there if it lacks it). `--deep` puts the dispute further down, `--count` is
programs a seed (300). `broken`, listed, and exit 1: a load Node and main answer alike and this tree does not. `repeated`, only
counted: the same, but Node refused the module in an earlier step and answers with the error it kept, where the tree links it again
(residual 4). A fix that wrongly keeps state of a failed link could hide in this count. Node runs twice; a load it answers in two
ways is `unsteady` and not compared (none so far).

| | `broken`, in turn | `broken`, at once | `repeated` | as Node (main 23793 / 23650) |
|---|---|---|---|---|
| `b32cf15284` | 153 | 261 | 0 / 0 | 25093 / 24741 |
| `5158fb8511` | 0 | 127 | 11 / 19 | 25631 / 25207 |

Of 26405 loads each, without `--deep`. Both are commits of PR #2294 (not merged), branch
`t3/fix-f17-star-export-conflict-after-side-effect`. With `--deep`, in turn, `5158fb8511` breaks one load of seed 301 and one of
309: a circle of `export *` after a failed import, where main agrees with Node by chance (without the failed import it does not).
In `programs.mjs` `try 1` and `try 2` name the try that is broken there; the first breaks four of the second's too.

Time of 1000 late importers, `node_modules/.bin/tsx $here/late-importers.mts <tree>` (what it loads: there), Node host, median of 9 (three processes of three), a shared machine:

| | in one graph | by an `import()` each |
|---|---|---|
| main | 160 ms | 2.3 s |
| `b32cf15284`: the stars asked for every name | 844 ms | 5.7 s |
| `5158fb8511`: for the disputed ones alone | 135 ms | 2.1 s |
