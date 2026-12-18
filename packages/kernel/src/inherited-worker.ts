import type { SyncRpcCallerContext } from './ipc/sync-handlers.ts';
import type { WorkerProcessHandle } from './process-handle.ts';
import type { WorkerProcessTable } from './process-record.ts';
import type { SpawnWorkerSpec } from './spawn-worker.ts';

/** One child on the blocked caller's physical descriptors. Drain before acquiring host admission. */
export async function startInheritedWorker(
  table: WorkerProcessTable,
  caller: SyncRpcCallerContext,
  command: string,
  prepare: (entry: SpawnWorkerSpec['entry']) => Promise<SpawnWorkerSpec>,
): Promise<WorkerProcessHandle> {
  const parent = table.callerRecord(caller);
  const stdio = parent?.stdio;
  if (!parent || !stdio || !parent.published) throw new Error('spawn: missing physical caller');
  const check = () => {
    if (
      table.callerRecord(caller) !== parent ||
      parent.terminationRequested ||
      stdio.child ||
      !table.isLive(parent)
    ) {
      throw new Error('spawn: unavailable physical caller');
    }
  };
  check();
  await stdio.receiver.committedPrefix();
  check();
  const spec = await prepare(stdio.entry);
  check();
  const child = table.startWorker(
    command,
    { ...spec, stdinMode: 'pull' },
    parent.pid,
    { federated: parent.upstreamAuthority },
    stdio,
  );
  stdio.child = child;
  child.once('close', () => {
    stdio.child = undefined;
  });
  if (stdio.size) child.resize(...stdio.size);
  return child;
}
