import { markAsUncloneable } from '../../../packages/runtime-js/src/builtins/worker_threads.ts';
import * as ownerIpc from '../../../packages/workbench/src/workers/owner-page-ipc.ts';

// Run as a kernel URL entry, with and without the owner's launch envelope.
function refusal(run: () => unknown, privateSend?: unknown) {
  try {
    run();
    return null;
  } catch (error) {
    if (!(error instanceof Error || error instanceof DOMException)) throw error;
    if (privateSend) assertPrivate(privateSend, error);
    return { name: error.name, message: error.message };
  }
}

function assertPrivate(send: unknown, target: object) {
  for (const key of Reflect.ownKeys(target)) {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    if (descriptor?.value === send) throw new Error(`private send exposed at ${String(key)}`);
  }
}

const marked = { seq: 1 };
markAsUncloneable(marked);
const checked = refusal(() => process.send?.(marked));
const claim = ownerIpc.claimOwnerPageSend;
if (process.argv.includes('ordinary')) {
  process.send?.({ checked, claim: refusal(claim) });
} else {
  const send = claim();
  for (const target of [process, globalThis, ownerIpc]) assertPrivate(send, target);
  send(marked);
  const bad = { fn() {} };
  const before = refusal(() => process.send?.(bad));
  const after = refusal(() => send(bad), send);
  process.send?.({ checked, before, after, claim: refusal(claim, send) });
  send({ seq: 3 });
  process.disconnect?.();
  if (send(bad) !== false) throw new Error('private send survived disconnect');
}
