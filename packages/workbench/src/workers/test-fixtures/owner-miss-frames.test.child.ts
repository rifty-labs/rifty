/**
 * Guest half of `owner-miss-frames.test.ts`: rifty `fs` over a real SAB sync-RPC ring whose
 * owner is the test's thread. Only the DOM Worker scope is stubbed. Each miss is asked by the
 * owner and answered with what it returned or threw and this realm's error counts.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { SabRing, SyncRpcClient } from '@riftydev/kernel';
import { existsSync, mkdirSync, statSync } from '@riftydev/runtime-js/builtins/fs';
import { installRemoteSyncFs } from '@riftydev/runtime-js/internal';
import { framesOf } from './error-frames-probe.ts';

const data = workerData as { sab: SharedArrayBuffer; capacity: number; beside: string };
const scope = globalThis as unknown as Record<string, unknown>;
scope.WorkerGlobalScope = function WorkerGlobalScope() {};
scope.postMessage = () => {};
const client = new SyncRpcClient(SabRing.attach(data.sab, data.capacity));
installRemoteSyncFs(
  (method, payload) => client.call(method, payload),
  (method, payload) => client.callBinary(method, payload),
);

const MISSES: Record<string, () => unknown> = {
  'existsSync of a missing file': () => existsSync('/w/nope'),
  'statSync throwIfNoEntry: false': () => statSync('/w/nope/deeper', { throwIfNoEntry: false }),
  'mkdirSync -p of a present directory': () => mkdirSync('/w/dir/sub', { recursive: true }),
  'statSync of a missing file': () => statSync('/w/nope'),
  'mkdirSync of a present directory': () => mkdirSync('/w/dir'),
  'a method beside fs': () => client.call(data.beside, null),
};

parentPort?.on('message', (name: string) => {
  let outcome = '';
  const frames = framesOf(() => {
    try {
      outcome = `returned ${String(MISSES[name]?.())}`;
    } catch (error) {
      const e = error as NodeJS.ErrnoException;
      outcome = `threw ${e.code} ${e.syscall}, own frame: ${/\n {4}at /.test(String(e.stack))}`;
    }
  });
  parentPort?.postMessage({ outcome, frames });
});
parentPort?.postMessage('ready');
