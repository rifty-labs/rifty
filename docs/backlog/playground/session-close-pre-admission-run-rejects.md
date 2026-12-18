---
area: playground
status: draft
title: ProjectSession.close() rejects when the project run is still before owner admission
created: 2026-12-18
why: A session closed while its run is not yet admitted by the owner rejects with the run's own close cancellation (`ClosedHandleError: Project terminal … is closed`); if a project switch hits that window, a teardown would be reported as a failure
sources: [PR #928 R1 review (GPT 6.3 Astra, Gemini 4 Neon)]
code: [packages/workbench/src/workbench/project-session.ts, packages/workbench/src/workbench/project-terminal.ts, packages/workbench/src/workbench/vite-project-runtime.ts, packages/workbench/src/workbench/node-project-runtime.ts]
---

## Context

Observed 2026-12-18 at `f80b618e3` (`ProjectSession`, `ProjectTerminal` and the
runtimes are unchanged from main `252be9ca8`), Node v24.16.0. Call
`session.run()`, then `session.close()` in the same turn:

```
preview exited rejected: ClosedHandleError ClosedHandleError: Project terminal s1 is closed
preview ready rejected: ClosedHandleError ClosedHandleError: Project terminal s1 is closed
preview session.close rejected: ClosedHandleError ClosedHandleError: Project terminal s1 is closed
node-cli exited rejected: ClosedHandleError ClosedHandleError: Project terminal s1 is closed
node-cli ready rejected: ClosedHandleError ClosedHandleError: Project terminal s1 is closed
node-cli session.close rejected: AggregateError ClosedHandleError: Project terminal s1 is closed; ClosedHandleError: Project terminal s1 is closed
```

Mechanism:

- `session.close()` closes the primary `ProjectTerminal`. Its run has no rid
  yet, so `close()` settles it by `failRun(closingError)`. The page never sends
  `pty:exec`, because `createRun` skips it once `terminalClosing` is set.
- `ProjectTerminal.close()` drops its own `closingError`.
- The runtimes do not drop it:
  - Preview runtime: `runtime.close()` calls `state.run.close()`. That shares
    the terminal's `closeRun` promise, so it rejects with `closingError`.
    `waitForRetirement` absorbs the error.
  - `createNodeCliProjectRuntime`: both `run.close()` and `retired` reject.
    `retired` rejects on its own, through `run.exited`. So two `closingError`s
    arrive as an `AggregateError`.
- A close after the run settled resolves. Preview: `physicalSettled`.
  Node-cli: the state was already deleted.

Probe. From the repo root, save it as `probe.ts`, bundle (CJS, the default
format) and run:

```sh
ESB=node_modules/.pnpm/esbuild@0.21.5/node_modules/esbuild/bin/esbuild
AL=$(for p in packages/*/; do n=$(basename "$p"); printf ' --alias:@riftydev/%s=./packages/%s' "$n" "$n"; done)
$ESB probe.ts --bundle --platform=node --outfile=/tmp/probe.cjs --alias:work=./packages/workbench/src $AL \
  --alias:@riftydev/vfs/internal=./packages/vfs/src/internal/index.ts \
  --alias:@riftydev/net/https=./packages/net/src/https.ts \
  --alias:@riftydev/io/internal=./packages/io/src/util/index.ts
node /tmp/probe.cjs
```


```ts
import { Shell } from '@riftydev/shell';
import { createPtyClient } from 'work/glue/pty-client.ts';
import { createVfsCommitCoordinator } from 'work/glue/vfs-commit-coordinator.ts';
import { SnapshotFs } from 'work/workbench/internal/snapshot-fs.ts';
import { createNodeCliProjectRuntime } from 'work/workbench/node-project-runtime.ts';
import { createProjectContentController } from 'work/workbench/project-content.ts';
import { createProjectSession } from 'work/workbench/project-session.ts';
import { createProjectTerminal } from 'work/workbench/project-terminal.ts';
import { createPreviewProjectRuntime } from 'work/workbench/vite-project-runtime.ts';
import { createPtyServer } from 'work/workers/pty-server.ts';

void (async () => {
for (const kind of ['preview', 'node-cli'] as const) {
  const client = createPtyClient({ send: (f) => queueMicrotask(() => void server.handleFrame(f)) });
  const server = createPtyServer({
    makeShell: () => new Shell({ cwd: '/', env: {} }),
    send: (f) => queueMicrotask(() => client.onFrame(f)),
  });
  const terminal = createProjectTerminal({ id: 's1', port: { ...client, closed: new Promise(() => {}), isAlive: () => true } });
  const runtime =
    kind === 'preview'
      ? createPreviewProjectRuntime({ terminal, line: 'cat', label: 'app' })
      : createNodeCliProjectRuntime({ terminal, entryPath: '/app/main.js', args: [] } as never);
  const content = createProjectContentController({
    projectRoot: '/home',
    snapshots: new SnapshotFs('/home'),
    committer: createVfsCommitCoordinator({ timeoutMs: 5000 }),
  });
  const session = createProjectSession({ terminal, runtime, content, createTerminal: () => terminal });
  const run = session.run();
  const show = (name: string, p: Promise<unknown>) =>
    p.then(() => console.log(kind, name, 'resolved'), (e: Error) => console.log(kind, name, 'rejected:', e.constructor.name, e.message));
  await Promise.all([show('ready', run.ready), show('exited', run.exited), show('session.close', session.close())]);
}
})();
```

User-action path, not yet observed in a browser: pick a project and switch to
another one while the first is still starting, before its run is admitted.
`projectBusy` clears after `bindProject` (`playground-app.tsx`), and admission
can come later. The switch would then reject with "Project switch failed" or
"Starter open failed".

## Question

- Is the browser path reachable? The window lasts from the run claim until owner
  admission, and it includes the owner's `pty:open` reply.
- A run closed before the owner admitted it has no exit. Which party absorbs the
  terminal's own close cancellation? Options:
  - the run's `close()` resolves (this does not cover node-cli `retired`, which
    rejects through `exited`);
  - each runtime recognizes the cancellation;
  - `ProjectSession.close()` drops it. Its `deduplicateCausalCloseErrors`
    already folds causal duplicates; this one passes because the terminal
    discarded its own `closingError`.

  Each option gives a different observable `run.close()` / `closed` result.
