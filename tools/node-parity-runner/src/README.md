# node-parity-runner source

Belongs: running a case on real Node and on rifty and comparing what each printed.
- entries: `cli.ts` (owns the verdict; the loop, `run-suite.ts`, runs in its child, since a default case shares that process), `cjs-graphs-cli.ts`, `esm-graph-matrix-cli.ts` (its graphs: `esm-graph-matrix.ts`);
- one case: `run-case.ts` (compare, take off what a case left on the runner), `diff.ts`, `types.ts`;
- the Node side: `run-in-node.ts`, `node-host-rejection-events.ts`;
- the rifty side: `run-in-rifty*.ts`, `run-stdout.ts`, `host-machine.ts`, `case-network-transport.ts`, `case-bounds.ts`, the Worker bundles (`kernel-worker-bundle.ts`, `bundle-entries.ts`, `worker-env-kernel-worker.ts`), `sync-child-case.ts`;
- case kinds with a protocol of their own: `tty-keys*.ts`, `node-cli-eval*.ts`;
- fixtures as `setup.files`/`setup.links`: `npm-tree-files.ts`, `pnpm-tree-files.ts`, `capture-pnpm-layout.ts`, `setup-links.ts`.

Not: cases (`../cases/`), fixture bytes (`../fixtures/`), rifty behaviour itself (its packages).

## What the verdict trusts

Status 0 = as many `pass` lines on fd 3 as `total` counted, no `fail`, and the loop's process ended with 0. A 0 of that process alone is not trusted: a case's exit listener or `process.exit` can set it. Another ending is: a listener that sets a code or throws found a failure no stdout shows.

Trusted, so a case can break it on purpose: a default case and every case file share the loop's process, its real `fs` (`process.getBuiltinModule`) and fd 3.
- a cut run whose case wrote exactly the missing `pass` lines is green;
- the runner waits for the loop to exit and for fd 3 to close: an `exit` listener that never returns, a replaced `process.exit` with a live handle, or a descendant given fd 3 holds it.

A debugger attaches to the parent, not to the cases; for them: `node --inspect-brk --import tsx tools/node-parity-runner/src/run-suite.ts <filter> 3>/dev/null`.

Repros, and the oracle process a killed loop leaves: `docs/backlog/toolchain-build/parity-verdict-shares-case-process.md`.
