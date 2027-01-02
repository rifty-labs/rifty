# `@riftydev/io` source

Belongs: what kernel, net and runtime-js share and none of them owns.
- Node's primitives: `buffer*.ts`, `event-emitter.ts` (`events/`), streams, `errors.ts`, `signals.ts`, `abort-signal-patch.ts`, `transfer-mode.ts`, `untransferable.ts`, `node-event-target-symbols.ts`;
- `builtin-registry.ts` and what an entry without a capability says (`absent-builtins.ts`);
- seams a lower package registers for a higher one, or a sibling it may not import: `loopback.ts` (net's HTTP route, for `fetch`), `socket-files.ts` (runtime-js's `fs`, for net's path sockets);
- the host as rifty sees it, captured before a guest can replace it: `host-broadcast-channel.ts`, `host-fetch.ts`, `deferral.ts`, `sleep-sync.ts`, `tab-memory.ts`, `page-memory.ts`, `guest-max-cpus.ts`;
- what realms of one project share by memory or by name: `port-table.ts`, `preview-protocol.ts`, `stdin-state.ts`, `process-exit.ts`, `install-record-name.ts`.

Not: a transport, a file system, a `node:` module of its own (`net`, `vfs`, `runtime-js`).
