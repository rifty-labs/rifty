# Fatal report place, Node realm rows (2027-01-01)

Node v24.16.0, linux-x64. rifty: parity runner `node-cli-eval` (the eval on a kernel Worker in Node), main
`45f45b5e25` and the B27 fix give the same bytes. `BOOM` = `throw new Error("boom")`.

| `-e` source | Node stderr head | rifty stderr |
|---|---|---|
| `process.on("uncaughtException",(e)=>{throw e});queueMicrotask(()=>{BOOM})` | `[eval]:1` / the line / `^` | `Error: boom` / `at [eval]:1:74` / trailer (status 7 both) |
| `process.stderr.cork();queueMicrotask(()=>{BOOM});await 0` (ES module by syntax) | `file://<root>/[eval1]:1` / the line / `^` / `Error: boom` / `at file://<root>/[eval1]:1:49` | `Error: boom` / trailer |
| `throw Object.defineProperty(new Error("boom"),"stack",{get(){throw new Error("getter")}})`; the same in a microtask, in a timer | `[eval]:1` / the line / `^` / `Error: boom` / the `--trace-uncaught` hint | `Error: boom` / the hint / trailer |

`child-worker` kind, a parent file spawning `node micro.js` (`queueMicrotask(()=>{BOOM})`), `node sync.js` (`BOOM`),
`node timer.js`: child status 1 and `Error: boom` on both; Node heads the child's report with `<root>/project/<file>:1`,
rifty with `Error: boom`.

Probe case: `tools/node-parity-runner/cases/process/eval-fatal-corked-stderr.case.ts` row
`corked-stack-getter-throws` (declared).
