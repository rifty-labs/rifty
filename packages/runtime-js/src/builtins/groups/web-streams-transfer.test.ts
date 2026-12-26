// Node's web streams carry their transfer between realms (ADR-0613): with the group, a guest's
// stream in a transfer list moves through clone admission and reads on the other side. Its own
// file: this realm keeps Node's web streams.
import { expect, it, vi } from 'vitest';

it("with the group: a guest's ReadableStream transfers and reads on the far side", async () => {
  vi.stubGlobal('WorkerGlobalScope', class {});
  const { nodeFetch } = await import('../fetch/install.ts');
  const { installFetchGlobals } = await import('../fetch-globals.ts');
  const { installCloneAdmission } = await import('../../internal/clone-admission.ts');
  installFetchGlobals(nodeFetch);
  installCloneAdmission();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue('chunk');
      controller.close();
    },
  });
  const moved = structuredClone(stream, { transfer: [stream] }) as ReadableStream<string>;
  expect(stream.locked).toBe(true);
  const reader = moved.getReader();
  expect(await reader.read()).toEqual({ value: 'chunk', done: false });
  expect((await reader.read()).done).toBe(true);
});
