---
area: runtime-js
status: draft
title: A child's end differs from Node's: a same-realm child's stdin hold and codes, and kill
created: 2026-11-30
why: the same-realm route (every command but `node` on the browser hosts, every child in-process) gives a child's parent a wrong exit code, no 'error' and no signal, so code that checks how a child ended takes the wrong branch
sources: [docs/backlog/runtime-js/reference/stream-core-consumer-guard-rows/README.md, docs/backlog/runtime-js/same-realm-child-async-throw-ownership.md]
code: [packages/runtime-js/src/builtins/child_process-exec.ts, packages/runtime-js/src/builtins/child_process.ts]
---

## Context

Found by unit 8b's consumer rows (program `packages/isolate-host/tests/fixtures/streams-scenario/g-child-stdio.cjs`),
against live Node v24.16.0, main `d57f31f18`. Split from `same-realm-child-async-throw-ownership`,
which owns a throw out of a child's callback.

Provenance: a row marked «8b» is `g-child-stdio`'s — Node's side 300 of 300 sequential and 300 of 300 at
16 in parallel, rifty's one outcome in 50 of 50 runs per host. «Probe» has no row: 3 of 3 runs on each side with the
same program, stdin `/dev/null`, rifty in-process (parity runner, seeded process), 2026-11-30.

| case | host | source | Node | rifty |
|---|---|---|---|---|
| `process.stdin.on('end', () => { process.exitCode = 3 })`, parent's `child.stdin.end()` at once | in-process | probe | No reader, no `end`, exit 0. With a `data` listener, `end` and exit 3. | Now matches Node (`child_process/same-realm-child-stream-owner`). |
| `process.exit(3)` in that listener, the parent's `child.stdin.end()` in a `'data'` handler of `child.stdout` | in-process | probe | `end()` returns, then `exit 3` | `exit 3` fires inside the parent's `end()`, the child exit no longer throws into the parent (#803) |
| `exec` of a failing child | in-process | probe | `code=2 killed=false` | `code=null killed=null` |
| `spawn('no-such-command')` | Workbench, SDK (`child_process.ts` same-realm route) | 8b | `error ENOENT`, stdout `'close'`, `close -2` | fixed by ADR-0595 (parity `child_process/missing-command-error`): Node's shape on every host |
| `spawn('node', …)`: a reader of `child.stdout` finishing (`'end'`, the pipeline callback, a readline `'close'`) | SDK (no-COI child) | 8b | before `'close'` of the child | fixed by PR #729: `'close'` after each pipe's `'end'` and close on every route (parity `child_process/child-stdio-end`); 8b rows `setEncoding`, readline, missing cwd/command equal Node on both browser hosts (pins moved) |
| `spawn('no-such-command')` called from a `setImmediate` callback; `'end'`/`'close'` of each pipe logged | in-process | probe (2 of 2 runs per side, 2026-12-10, PR sh-shared-stdin-order) | `error ENOENT stdin:close stdout:end stderr:end stderr:close close:-2 stdout:close` (called from main script, a timer or a tick: `stdin:close` last) | `stdin:close` last whatever the caller's phase |
| `spawn('kill', ['-USR2', String(process.pid)])` | SDK (Workbench: as Node since ADR-0634) | 8b | `close 0`, `SIGUSR2` delivered | `close 1`, no signal: the program is pid 1, which is the host's |

In-process, Node 24.16.0 vs PR #1046 (2026-12-23), signals to a same-realm child:

- `child.kill('SIGTERM')` in the turn of the `spawn`: the child's main script still runs first. Node ends it before.
- `process.kill(child.pid)`, then `process.kill(child.pid, 0)` in the same turn: `ESRCH`. Node: `true` until `'exit'`.
- A caught signal with only a `setImmediate` left can go unheard.
- `process.on('SIGKILL', …)` in the child is accepted. Node throws `uv_signal_start EINVAL`.

Chromium, SDK without `toolchain`, main `6fbe4324a0`, 3 of 3 runs, 2027-01-01: a child whose body calls `process.stdin.read()` and then listens to
`'data'`, given `child.stdin.end(Buffer.alloc(300000))` at once, never ends (Node: reads all, 20 of 20). By reading: the rest of a write over the
pipe's capacity waits for a turn of the parent's (`child_process-same-realm-stdin.ts` `#pump`), and nothing wakes the child's read after it.

In-process, Node 24.16.0 vs main `650a7269c` and PR #803
(`child_process-retirement.test.ts`):

PR #803 checks whether Node would admit the tick. Call
`disconnect()` in an exit listener, throw, catch the throw, clear `_exiting`
and end the leaf's stdin. Node 24.16.0 logs `hook;connected false;after;cancel;ERR_IPC_DISCONNECTED;`.
The tick refused during exit never emits `disconnect`. PR #803 stops after
`cancel`. Main emits `disconnect` inside the hook and also misses the error.
PR #1054 gave the channel Node's ticks and that error; this program was not run again.

A fork can already have a kernel outcome when its parent aborts from
`spawn` or `disconnect`. In the Node 24.16.0 probe the leaf runs
`process.exit(0)` or `process.disconnect()`, respectively. Node, main and
PR #803 emit `ABORT_ERR` and set `killed`. Node reported SIGTERM in both
runs. The same-realm child kept exit 0 on main and PR #803.

PR #803 `cdccde0d3`, in-process `spawn('/bin/sh', ['-c', 'echo hello'], {signal})` with unread stdout: unlike Node 24.16.0 and main `650a7269c`, the child retained the signal and its 1 MiB abort reason until drain and close (12/12 with `--expose-gc`, none retained after each close).

COI Workbench, a parent hears late that its child has ended (main `a72ba60ad5` and PR #2016 alike, 2026-12-29; no program of Node's side
measured). jest 30.5.1 with `-w 3`, all on one core beside a busy loop, from jest-worker's `END` to the parent's `'exit'`: the children of the
first scan of the files 2.5–3.1 s (4 of 4 runs), those that ran tests 41–264 ms (40 rounds). The child itself is out in 43 ms at most. On an
idle machine that first scan took 1.05 s. jest force-exits a child after 500 ms and prints so when it ran tests: seen once in CI
(`jest-30.spec.ts`, PR #2016), not reproduced. Not looked into: whether the parent's thread or the news of the end is late.

COI Workbench, a fork child that sends 125 messages, calls `process.disconnect()` and exits 5 (PR #1441
review, 2026-12-24, the base alike). A parent blocked meanwhile gets `125 messages, disconnect, exit`; Node
24.16.0: `125 messages, exit, close, disconnect` (12 of 12). A parent that is not blocked gets `disconnect`
before `exit` in both.

COI, the same review, `child.stdin` (whether before #1441 too: not measured). A child that exits with a
write under way: Node gives the stream's `error` and `close` before the child's `exit`, here after. `stdin.end(cb)`
inside the `exit` listener: here `cb` gets `ERR_STREAM_DESTROYED`, Node does not call it.
A launch that fails, in-process against Node 24.16.0 (2026-12-28, PR #1871): after the parent's own
`disconnect()` the child still emits `close` (Node: none); a `stdin.write` callback gets `EPIPE` after `close`
(Node: right after `error`); `for await` over `stdout` ends after `stderr`'s `end` (Node: before it); an order
of its own when the program destroys a pipe itself; `connected` is already false in a pending `send`'s callback
(Node: true); after `stdin.end()` without data stdin closes at once (Node: last); of two failed launches in a row
the second's `close` comes later than Node's. The last two are main's too.
`send` does not check its message (PR #1954 review): `undefined`, a function and `{ a: 1n }` give `true` and then
`EPIPE`; Node throws `ERR_MISSING_ARGS`, `ERR_INVALID_ARG_TYPE` and a `TypeError`.

2026-12-28, Chromium COI Workbench, after the exit status change. Run
`fork('./ok.cjs', [], {silent: true})` with `process.exitCode = 0` and no input.
Record `exitCode/signalCode` in stdin's `end()`, `_destroy()` and `'close'`, and in
the child's `'exit'`. Worker `_signalEof()` calls `end()` before IPC delivers exit.
All three stdin observations see null/null, then exit sees 0/null (20/20).
`spawn('node', ['ok.cjs'])` sees null/null only at `end()` (20/20).
Node v24.16.0 calls no `end()` and shows 0/null at destruction, exit and stdin close
for both (20/20 each). With IPC enabled for spawn, execaNode 9.6.1 and 10.2.1 report
exit 0 for an idle child and 7 after two messages, as Node does (Chromium Workbench
and no-COI SDK, `execa.spec.ts`). Early stdin cleanup did not change those results.
Separate case on both hosts (20/20): child closes fd 0, writes a ready byte and
waits for IPC. Parent writes one byte on ready and signals the child in the write
callback. EPIPE and stdin close see null/null before the child exits.

2026-12-28, Chromium SDK without COI, before and after the exit status change.
`execa('node', ['-e', 'setInterval(()=>{},1000)'], {timeout: 200})` rejects with
`signal: 'SIGTERM', timedOut: false` in 5.1.1 and 8.0.1. Node v24.16.0 and COI
report the same signal with `timedOut: true`, as do 9.6.1 and 10.2.1 on both hosts.
5 and 8 pass the timeout to `spawn`, then arm their own timer (`lib/kill.js`).
Trace `child.kill` calls and `exit` (5/5 per version and host). Node and COI:
spawn timer kills, execa timer kills and rejects, then exit. Without COI:
spawn timer kills, returns, microtask, exit, rejection with `timedOut: false`.
The no-COI Worker uses a same-realm process handle. Signal and exit delivery
run as microtasks (`ChildProcess.kill`, `deferTask`), before the second timer.
The exit promise's `finally` clears that timer. With only an external timer
calling `kill()` then settling its promise, it beats exit on all three hosts (5/5).

Other root listener differences on main `650a7269c` and PR #803, in-process.

- Abort a fork with no error listener or a throwing one inside an exit hook.
  The host can receive `ABORT_ERR` or the listener error, even if the hook
  throws and the parent survives. Node refuses the error-reporting tick.
- A fast non-fork spawn can report a listener throw late. Node reports a
  `spawn` throw before `exit`. Main can swallow it. PR #803 can emit `exit`
  before the host sees it.

The browser stream-core switch (`stream-core-node-sources`) owns the stdin
reader check. The same-realm stdin emitter delivers EOF even without a reader.
A reentrant `end()` during child entry can also deliver EOF twice. Check the
writing side at that switch too. A root's queued `child.stdin.write` callback
can run after `process.exit()`, and `child.stdin` can emit `close` after
`process.reallyExit()` (main `650a7269c` and PR #803).

An in-process root exits on its fork's ready message and disconnects in its
exit listener. A leaf waiting on `setImmediate` to finish can remain live
(three refs on main `650a7269c` and PR #803). `runImmediateTurn` checks the
exiting root before the child's callback can run.

PR #803, in-process, Node 24.16.0 and main `650a7269c`. From a root
`exec('echo ok', {timeout:60000})`, queue `process.exit(7)` in a microtask
from the child's `exit` listener. Both rifty trees can keep the collector
deadline until it fires, with or without an abort signal. The microtask also
exposes the internal exit signal to the host. Node exits 7 and leaves no
parent process. The nested collector cases in
`tests/conformance/builtins/child-process-owner-retire.test.ts` cover retirement
during exit and before close. Generic microtask ownership remains open.

Rows on the browser hosts only where a command other than `node` takes this route. Fault:
`provenance-lie` (a wrong exit code is success-shaped).

Dedup: `same-realm-child-async-throw-ownership` (throws), `same-realm-child-process-object-shape`
(members), `child-stdin-destroy-no-eof` (stdin destroy); `'spawn'` is emitted since PR #729.

2026-12-12, in-process probes on `92efd5ea6` and `121a39b6d` against Node v24.16.0.
A CJS dependency loaded through `module.createRequire` schedules
`setTimeout(() => process.stdout.write(process.arch), 15)`. Node prints its CPU.
Both builds close the child with exit 0 and empty stdout. The free timer bypasses
the child's tracked timers. On `121a39b6d` both `globalThis.setTimeout` and
`require('timers').setTimeout` keep the child alive and print `wasm32`.

### Sequential file reads after await

2026-12-16, Node v24.16.0. In-process parity runner with `stdin: []`, spawn
`node child.cjs` with a file `f` containing `x`. Collect stdout until close.

```js
(async () => {
  const { readFile } = require('fs/promises')
  for (let i = 0; i < 3; i++) process.stdout.write(await readFile('f', 'utf8'))
  process.stdout.write('done')
})()
```

Node printed `xxxdone`. Main `650a7269c` printed nothing in five runs.
On `23edf2d7d` four runs printed `x` and one printed `xx`. All returned 0
with empty stderr. The child can close successfully before printing all three results.
Putting `return` before the async call kept both rifty builds alive for
`xxxdone` in five runs each. Node printed the same output with either form.

### Child ownership after await

2026-12-17, in-process same-realm spawn. Node 24.16.0 prints
`hello-worldhello-world`. The child closes with code 0 and empty stdout
on main `f254b874a`, with only `hello-world` on `331eb8fa7`. The second
fetch starts after the first body resolves, outside the synchronous
`inProcess` binding. Prepend `await Promise.resolve()` inside the async
function and both rifty builds print nothing.

From the repo root, compare stdout at close. The server stays available
to requests that outlive the child.

```sh
node --import tsx --input-type=module <<'JS'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { promisify } from 'node:util'
import './packages/runtime-js/src/builtins/index.ts'
import { spawn } from './packages/runtime-js/src/builtins/child_process.ts'
import { writeFileSync } from './packages/runtime-js/src/builtins/fs.ts'
import { installNodeFetch } from './packages/runtime-js/src/builtins/fetch/install.ts'
const server = createServer((_, res) => {
  res.write('hello-')
  setTimeout(() => res.end('world'), 50)
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const url = 'http://127.0.0.1:' + server.address().port
const source = `(async () => {
  for (let i = 0; i < 2; i++)
    process.stdout.write(await (await fetch('${url}')).text())
})()`
console.log('Node', (await promisify(execFile)(process.execPath, ['-e', source])).stdout)
installNodeFetch()
writeFileSync('/child.cjs', source)
const child = spawn('node', ['/child.cjs'])
let output = ''
child.stdout.on('data', chunk => output += chunk)
child.stdin.end()
console.log('rifty', await new Promise(r => child.once('close', r)), JSON.stringify(output))
server.unref()
JS
```

On both builds, after `await Promise.resolve()`, a file-backed 16 MiB
Blob stream and a chain of 100 callback `fs.readFile` calls on a one-byte
file can also lose their final output. Each left one root ref at child
close. Global and `node:timers` callback timeouts (30 ms) still printed.
`node:timers/promises` lost output even with a synchronous start.
Its functions (`timers.promises` is the same object) use the parent's timers, PR #1532 review, in-process, Node 24.16.0:
`setTimeout(30, 'held').then(console.log)` prints nothing (Node `held`); after `setImmediate().then(write); process.exit(0)`
`write` runs (Node: not); `util.promisify(setImmediate)('ok')` ends the child with a `TypeError` (Node resolves `ok`).
Fix: one `timers/promises` object per child over its `createTimerScope`.
After an `await` the warnings of `util.deprecate` and `util.promisify` (`DEP0174`), `util.debuglog` and
`util.styleText`'s stream are the parent's too, and what a `callbackify` callback throws misses the child's `uncaughtException` (PR #1833 review; before one they are the child's,
parity `child_process/same-realm-util`).
A same-realm child waits for what it started whatever `unref()` it calls, on every form (Node 24.16.0: it ends at once, the program
goes on), so the callback and `'close'` of an unref'd program run too. Letting it end at `unref()` was tried in PR #1868 and dropped:
its end takes its descendants along (`terminateDescendants`, `process-manager.ts`), so `spawn(…, { detached: true, stdio: 'ignore' }).unref()`
lost its program, and pending `stdin` writes and an `exec` `timeout` lost their callbacks. First a program has to outlive its parent.
Scenario: a command starts a background program with `{ detached: true, stdio: 'ignore' }` and `unref()` and returns the prompt (a bundler's or
a compiler's daemon, a CLI run by `npx` that leaves its server up); the next command finds it running. Here the command does not return while
the program lives. Guard: parity `child_process/same-realm-unref-finishes`. `child_process.fork.length` is 3 (Node 1).
A same-realm child's pending `setImmediate` also holds the parent (`holdLoop` counts both): after `spawn('node', …).unref()` of
a child that queues immediates for 400 ms, the parent's unref'd 100 ms timer fires (Node: not; the child's `setTimeout` does not hold it).

Explicit exit is separate. With the same server, start `r.text()` in
the fetch reaction, chain a request to `/late` on success and schedule
`setTimeout(() => process.exit(7), 0)`. Keep a 1 s fallback timer at
entry. Both builds exit 7 and still send `/late`. Node exits 7 without
the second request.

On `88acf6b21`, checking the child’s end signal suppresses the late body callback. Headers
can still arrive after exit. Delay the entire reply 100 ms and run
`fetch(url).then(() => fetch(url + '/late'))` with a 20 ms exit 7 timer.
The server still saw `/late` in-process, never on Node 24.16.0.

A same-realm child’s `globalThis` inherits the parent realm’s objects. Sharing streams this way is outside the process contract. After exit a retained Blob stream can pin its child and a fetch body read may never finish.

### Backpressure during pipeTo

2026-12-17, same in-process spawn probe as above. Set `Connection: close`,
write `'x'.repeat(131072)`, then `res.end('world')` after 350 ms.
Replace `source` with the following.

```js
const source = `fetch('${url}/').then(async r => {
  console.log('headers')
  let n = 0
  await r.body.pipeTo(new WritableStream({
    write(chunk) {
      const first = n === 0
      n += chunk.byteLength
      if (first) return new Promise(done => setTimeout(done, 70).unref())
    }
  }))
  console.log(n)
})`
```

Node 24.16.0 printed `headers` and `131077`. Main `f254b874a` printed
nothing. `88acf6b21` printed only `headers`. All exited 0. While the
sink waits on the unref’ed timer, a full queue can stop host pulls
even though the pipeline still needs the tail.

A program from stdin or `-p` gets a message before it listens, then calls `process.disconnect()` in its
`'message'` listener. Node 24.16.0 throws `TypeError: Cannot set properties of null (setting
'Symbol(kPendingMessages)')`, exit 1; rifty exits 0 (20/20 each, PR #1954 review). A `fork` child that listens after 75 ms does the same.

### B13(a): a child's death, and its table

Acceptance: the facets table `tools/node-parity-runner/facets/` (347 cells, action × moment × scenario ×
`spawn`/`fork`, kinds 4 and 5 as rows; not in CI since #2381 (Node raced itself on a runner); run by `pnpm test:parity '' tools/node-parity-runner/facets`).
Four cells of kind 4 (`fork` after 2 or 4 `setImmediate`) are in no gate, `tools/node-parity-runner/facets-races/`:
`main` raced itself in the two of one child (1 of 55 runs each), the two of a pair wait on the same timer
(55 of 55 alike); once they give one answer they belong in the table.
Its declared cells (`child-death-facets-declared.ts`) name `main`'s known differences by kind; a change
that makes a cell Node's reds its row: the row goes, or becomes a `race` where Node gave several answers.
Already on `main` (`pid-gone-first`): a killed fork's pid is `ESRCH` while
`signalCode` is `null` and its channel open (`fork one`/`pair` × `micro`/`imm read`).
A parent that checks it by `process.kill(pid, 0)` reads it gone, by `signalCode`/`connected` alive. SIGTERM by pid, read a microtask
or a `setImmediate` later: Node 24.16.0 pid answers, `null`, connected, 120 of 120 (after `setImmediate` 119, 1 `'exit'` already heard);
`main` `ESRCH`, `null`, connected, 120 of 120 each (`main` 080cf6650b 70 runs, 3b44a6bb6e 10, 2490aa86ed 30, 1727b2566e 10; in-process).
The same fork read 2 or 4 `setImmediate` after its stdout's `'end'` (`facets-races/`; program without the table:
[fork-killed-after-immediates.js](reference/child-lifecycle-gaps/fork-killed-after-immediates.js)): on `main` one program reads it connected
in most runs and disconnected in some — `main` 1727b2566e, in-process, 20 runs each: 2 immediates 19 connected, 1 not; 4 immediates 20
connected. Node's answer there: the cells' (`facets-races/` header).
`fork pair end-t2 read` (declared `pid-gone-first`), on 2 cores (`taskset -c 0-1` on `pnpm test:parity ''
tools/node-parity-runner/facets`, load 14): 1 of 30 runs `end; disconnect; exit null SIGTERM; close null SIGTERM; ACT pid ESRCH
killed false code null sig SIGTERM conn false chan false` in place of `end; disconnect; ACT pid ESRCH … sig null …; exit; close`;
0 of 30 unbound, 0 of 15 under `CPUQuota=25%` (`a758374d73`, `main`'s `src`).

What the table does not judge:
- a real signal: in and after `'exit'` `kill()` and `kill(pid)` send 0;
- a symbol on `ChildProcess` other than `Symbol.dispose`, and a field that appears at the death;
- `fork one`/`pair end-t2 read` are judged, but wait on the same host timers of `main` as the four cells out of the
  gate (one answer in 125 of 125 runs).

#### Not a death by a signal

Declared in the same table, `main` 080cf6650b, 40 of 40 runs in-process (`own-end-at-once`, `no-dispose`,
`members`). In the `helper` rows a sibling is killed beside it:
- a `spawn`ed child that ends by itself is heard by the parent's next microtask after the `child.stdin.write('go')`
  that ended it: `'exit'` has come, `kill()` is `false`; Node: `true`, `'exit'` later (`spawn helper micro kill`);
  a `fork`ed one, ended by `send('go')`, is `ESRCH` by the next `setImmediate`, its `'exit'` later; with a `kill()` after one microtask it
  is `kill()` `true`, then `exit 5` (Node: `exit null SIGTERM`; `fork helper micro kill`); 120 of 120 each side, `main` 080cf6650b (70 runs),
  3b44a6bb6e (10), 2490aa86ed (30), 1727b2566e (10). Without a sibling ([own-end.js](reference/child-lifecycle-gaps/own-end.js)), Node 24.16.0
  and `main` 1727b2566e, 20 runs each: Node pid answers, `exitCode` `null` after a microtask and after a `setImmediate`, `spawn` and `fork`;
  `main` `spawn`: `'exit'` before the microtask, `ESRCH`, `exitCode` 5; `fork`: pid answers after the microtask, `ESRCH` and `null`
  after the `setImmediate`, `'exit'` not yet heard;
- `child[Symbol.dispose]` is absent: calling it throws TypeError, Node kills the child (`spawn helper before dispose`);
- `handle`, `ownerProcess`, `ownerBootstrap`, `inboundIpc`, `finishIpc`, `emitToOwner`, `cwd` are public on a
  child, Node has none of them (`members spawn`/`fork`).

## Next

Owner runtime-js (same-realm child lifecycle). RED first: the 8b rows.
