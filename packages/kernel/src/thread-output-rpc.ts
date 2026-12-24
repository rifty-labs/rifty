/**
 * A thread writes its process's fd 1/2 itself, as in Node: a sync request to the realm that serves
 * its ring, which projects the bytes as that process's own output. Through the creator's event loop
 * they would wait for it, and be lost when it blocks until the thread has written, then ends (pino).
 */

import { deferTask } from '@riftydev/io';
import type { SyncRpcCallerContext, SyncRpcHandlers } from './ipc/sync-handlers.ts';
import type { ProcessRecord } from './process-record.ts';
import type {
  KernelProcessOutput,
  KernelStdioOutputWriter,
  KernelSyncApi,
} from './shared-globals.ts';

const METHOD = 'kernel.process-output';
/** Per request; the ring's slot is 1 MiB. */
const CHUNK = 256 * 1024;
const processes = new WeakMap<SyncRpcCallerContext, ProcessRecord>();
const installed = new WeakSet<SyncRpcHandlers>();

/** The thread's attachment, never a pid it names, selects the process. */
export function registerThreadOutput(
  handlers: SyncRpcHandlers,
  thread: SyncRpcCallerContext,
  process: ProcessRecord,
): void {
  processes.set(thread, process);
  if (installed.has(handlers)) return;
  installed.add(handlers);
  handlers.register(METHOD, write, { decodeBinaryRequest: (payload) => payload });
}

function write(payload: unknown, thread?: SyncRpcCallerContext): Promise<null> {
  const stdio = thread && processes.get(thread)?.stdio;
  if (!stdio) throw Object.assign(new Error('process output: closed caller'), { code: 'EBADF' });
  if (!(payload instanceof Uint8Array) || (payload[0] !== 1 && payload[0] !== 2))
    throw new TypeError('invalid process output');
  const stream = payload[0] === 1 ? 'stdout' : 'stderr';
  return new Promise((resolve) => {
    // Behind what the process had already written: the thread may write because it was told to.
    stdio.receiver
      .committedPrefix(() => {
        // Its thread was terminated, and its creator may have written since.
        if (thread.detached?.aborted) return;
        // Written, whatever the reader does: an error of its listener is its realm's uncaught one.
        resolve(null);
        try {
          stdio.project(stream, payload.subarray(1));
        } catch (error) {
          deferTask(() => {
            throw error;
          });
        }
      })
      // The process's output has ended, its threads end with it: no reply, nothing runs after.
      .catch(() => {});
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
