import type { StdinState } from '@riftydev/io';
import type { SyncRpcClient } from './ipc/sync-client.ts';
import type { SyncRpcCallerContext, SyncRpcDispatcher } from './ipc/sync-dispatch.ts';
import type { KernelStdioInputReader } from './shared-globals.ts';
import { WorkerInput } from './worker-stdin.ts';

const METHOD = 'kernel.stdin';
interface InputBinding {
  readonly input: WorkerInput;
  dispose(): void;
}
const inputs = new WeakMap<SyncRpcCallerContext, InputBinding>();
const installed = new WeakSet<SyncRpcDispatcher>();

/** The dispatcher attachment, never a guest PID, selects its physical input. */
export function registerWorkerInput(
  dispatcher: SyncRpcDispatcher,
  context: SyncRpcCallerContext,
  notify: () => void,
  from?: SyncRpcCallerContext,
): InputBinding {
  if (!installed.has(dispatcher)) {
    dispatcher.register(METHOD, (payload, caller) => {
      const binding = caller === undefined ? undefined : inputs.get(caller);
      if (!binding)
        throw Object.assign(new Error('worker stdin: closed caller'), { code: 'EBADF' });
      if (typeof payload !== 'object' || payload === null)
        throw new TypeError('invalid stdin request');
      const request = payload as { op?: unknown; length?: unknown; wait?: unknown };
      if (request.op === 'close') {
        binding.dispose();
        return null;
      }
      if (request.op === 'ready') return binding.input.ready();
      if (request.op === 'unwant') {
        binding.input.unwant();
        return null;
      }
      if (
        request.op !== 'read' ||
        typeof request.length !== 'number' ||
        typeof request.wait !== 'boolean'
      ) {
        throw new TypeError('invalid stdin read');
      }
      return binding.input.read(request.length, request.wait);
    });
    installed.add(dispatcher);
  }
  const input = from ? inputs.get(from)?.input : new WorkerInput(notify);
  if (!input) throw Object.assign(new Error('worker stdin: closed lender'), { code: 'EBADF' });
  const close = from ? input.lend(notify) : () => input.close();
  const binding = {
    input,
    dispose() {
      if (inputs.delete(context)) close();
    },
  };
  inputs.set(context, binding);
  return binding;
}

export function workerInputReader(
  api: Pick<SyncRpcClient, 'call' | 'ask'>,
): KernelStdioInputReader {
  return {
    read(length, wait) {
      const result = api.call(METHOD, { op: 'read', length, wait });
      if (result !== null && !(result instanceof Uint8Array))
        throw new TypeError('invalid stdin reply');
      return result;
    },
    ready(ms) {
      return api.ask<StdinState>(METHOD, { op: 'ready' }, ms) ?? 'none';
    },
    unwant() {
      api.call(METHOD, { op: 'unwant' });
    },
    close() {
      api.call(METHOD, { op: 'close' });
    },
  };
}
