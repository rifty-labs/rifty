import type { SyncRpcCallerContext, SyncRpcDispatcher } from './ipc/sync-dispatch.ts';
import type { KernelStdioInputReader, KernelSyncApi } from './shared-globals.ts';
import { WORKER_INPUT_CAPACITY, WorkerInput } from './worker-stdin.ts';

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

/**
 * fd 0 of a caller blocked on its ring, for the child it waits for: read on the child's demand, the
 * rest stays. `null`: the caller closed it.
 */
export function borrowWorkerInput(
  caller: SyncRpcCallerContext,
): {
  read(signal?: AbortSignal, length?: number): Promise<Uint8Array | null>;
  release(): void;
} | null {
  const input = inputs.get(caller)?.input;
  if (input === undefined) return null;
  const release = input.lend(() => {});
  return {
    release,
    async read(signal, length) {
      if (signal?.aborted) return null;
      const withdraw = (): void => input.withdraw();
      signal?.addEventListener('abort', withdraw, { once: true });
      try {
        const bytes = await input.read(
          Math.min(length ?? Number.POSITIVE_INFINITY, WORKER_INPUT_CAPACITY),
          true,
        );
        return bytes?.length ? bytes : null;
      } finally {
        signal?.removeEventListener('abort', withdraw);
      }
    },
  };
}

export function workerInputReader(api: KernelSyncApi): KernelStdioInputReader {
  return {
    read(length, wait) {
      const result = api.call(METHOD, { op: 'read', length, wait });
      if (result !== null && !(result instanceof Uint8Array))
        throw new TypeError('invalid stdin reply');
      return result;
    },
    unwant() {
      api.call(METHOD, { op: 'unwant' });
    },
    close() {
      api.call(METHOD, { op: 'close' });
    },
  };
}
