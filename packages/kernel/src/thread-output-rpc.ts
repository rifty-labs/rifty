/**
 * A thread writes its process's fd 1/2 itself, as in Node: a sync request to the realm that serves
 * its ring, which projects the bytes as that process's own output. Through the creator's event loop
 * they would wait for it, and be lost when it blocks until the thread has written, then ends (pino).
 */

import type { SyncRpcCallerContext, SyncRpcHandlers } from './ipc/sync-handlers.ts';
import type { ProcessRecord } from './process-record.ts';
import type {
  KernelProcessOutput,
  KernelStdioOutputWriter,
  KernelSyncApi,
} from './shared-globals.ts';
import type { WorkerStdioOutputReceiver } from './worker-stdio-drain.ts';

const METHOD = 'kernel.process-output';
/** Per request; the ring's slot is 1 MiB. */
const CHUNK = 256 * 1024;
const threads = new WeakMap<
  SyncRpcCallerContext,
  { readonly process: ProcessRecord; readonly dropped: Int32Array }
>();
const installed = new WeakSet<SyncRpcHandlers>();

/** The thread's attachment, never a pid it names, selects the process. */
export function registerThreadOutput(
  handlers: SyncRpcHandlers,
  thread: SyncRpcCallerContext,
  process: ProcessRecord,
): void {
  // Its creator may write as soon as it has terminated it, and be read in another realm.
  const dropped = new Int32Array(new SharedArrayBuffer(4));
  thread.detached?.addEventListener('abort', () => Atomics.store(dropped, 0, 1));
  threads.set(thread, { process, dropped });
  if (installed.has(handlers)) return;
  installed.add(handlers);
  handlers.register(METHOD, write, { decodeBinaryRequest: (payload) => payload });
}

function write(payload: unknown, caller?: SyncRpcCallerContext): Promise<null> {
  const thread = caller && threads.get(caller);
  const writeOutput = thread?.process.writeOutput;
  if (!writeOutput)
    throw Object.assign(new Error('process output: closed caller'), { code: 'EBADF' });
  if (!(payload instanceof Uint8Array) || (payload[0] !== 1 && payload[0] !== 2))
    throw new TypeError('invalid process output');
  const stream = payload[0] === 1 ? 'stdout' : 'stderr';
  const { dropped } = thread;
  const shown = writeOutput(stream, payload.subarray(1), dropped);
  return new Promise((resolve) => {
    // The process's output has ended, its threads end with it: no reply, nothing runs after.
    shown.then(() => Atomics.load(dropped, 0) === 0 && resolve(null)).catch(() => {});
  });
}

/** Behind what the process had already written: the thread may write because it was told to. */
export function outputBehind(
  receiver: Pick<WorkerStdioOutputReceiver, 'committedPrefix'>,
  project: (stream: 'stdout' | 'stderr', bytes: Uint8Array) => void,
): NonNullable<ProcessRecord['writeOutput']> {
  return (stream, bytes, dropped) =>
    receiver.committedPrefix(() => {
      if (Atomics.load(dropped, 0) === 0) project(stream, bytes);
    });
}

/** The thread's side. */
export function processOutput(api: KernelSyncApi): KernelProcessOutput {
  const writer = (fd: 1 | 2): KernelStdioOutputWriter => ({
    write(bytes) {
      for (let start = 0; start < bytes.length; start += CHUNK) {
        const chunk = bytes.subarray(start, start + CHUNK);
        const payload = new Uint8Array(chunk.length + 1);
        payload[0] = fd;
        payload.set(chunk, 1);
        api.callBinary(METHOD, payload);
      }
    },
  });
  return { stdout: writer(1), stderr: writer(2) };
}
