# node-parity-runner source

Belongs: running a case on real Node and on rifty and comparing what each printed.
- entries: `cli.ts` (owns the verdict; the loop, `run-suite.ts`, runs in its child, since a default case shares that process), `cjs-graphs-cli.ts`, `esm-graph-matrix-cli.ts` (its graphs: `esm-graph-matrix.ts`);
- one case: `run-case.ts` (compare, take off what a case left on the runner), `diff.ts`, `types.ts`;
- the Node side: `run-in-node.ts`, `node-host-rejection-events.ts`;
- the rifty side: `run-in-rifty*.ts`, `run-stdout.ts`, `host-machine.ts`, `case-network-transport.ts`, `case-bounds.ts`, the Worker bundles (`kernel-worker-bundle.ts`, `bundle-entries.ts`, `worker-env-kernel-worker.ts`), `sync-child-case.ts`;
- case kinds with a protocol of their own: `tty-keys*.ts`, `node-cli-eval*.ts`;
- fixtures as `setup.files`/`setup.links`: `npm-tree-files.ts`, `pnpm-tree-files.ts`, `capture-pnpm-layout.ts`, `setup-links.ts`.

Not: cases (`../cases/`), fixture bytes (`../fixtures/`), rifty behaviour itself (its packages).
