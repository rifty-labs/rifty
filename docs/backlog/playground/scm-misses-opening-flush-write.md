---
area: playground
status: draft
title: Git panel misses a write published during the opening archive flush
created: 2026-12-16
why: A file created while session tools open can be absent from automatic status even after durability settles.
sources: [PR #793 review, ADR-0599]
code: [packages/workbench/src/workers/playground-session-tools-owner.ts, packages/workbench/src/workers/playground-archive-integration.ts, packages/workbench/src/workers/playground-session-tools-owner-reach.contract.test.ts]
---

## Context

Reproduced on main `650a7269c` (Node 24.16.0) using the owner reach contract's
`session()` and a backing store that holds its first flush.

```ts
const started = Promise.withResolvers<void>();
const release = Promise.withResolvers<void>();
class OpeningStore extends MemoryFsSync {
  async flush() {
    started.resolve();
    await release.promise;
  }
}
const opening = session(new OpeningStore());
await started.promise;
syncMirror().writeFileSync(`${ROOT}/earlier`, encoder.encode('before subscription'));
await new Promise((resolve) => setTimeout(resolve, 0)); // let the journal pump run
release.resolve();
const s = await opening;
await s.quiesce();
await s.automaticIsTruth(); // fails
```

After two durability requests, zero automatic refreshes and an empty change
list. Explicit refresh shows `?? /earlier`. The SCM adapter reads before
`createOwnerPlaygroundArchive` drains the store. The project revision
subscription starts afterwards. Reachability through the page during
opening is unverified.
