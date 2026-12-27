import type { StdinState } from '@riftydev/io';
import { ANSWER_MS, type SyncRpcClient } from './ipc/sync-client.ts';
import type { SyncRpcCallerContext, SyncRpcDispatcher } from './ipc/sync-dispatch.ts';
import type { KernelStdioInputReader } from './shared-globals.ts';
import { WORKER_INPUT_CAPACITY, WorkerInput } from './worker-stdin.ts';

const METHOD = 'kernel.stdin';
const HOST_SET_TIMEOUT = /* @__PURE__ */ globalThis.setTimeout.bind(globalThis);
const HOST_CLEAR_TIMEOUT = /* @__PURE__ */ globalThis.clearTimeout.bind(globalThis);
interface InputBinding {
  readonly input: WorkerInput;
  dispose(): void;
}
const inputs = new WeakMap<SyncRpcCallerContext, InputBinding>();
const installed = new WeakSet<SyncRpcDispatcher>();

/**
 * Answered from here in `ms`, the source's holder busy or not: an answer that never came would hold
 * the asker's ring, and with it the child's every other call.
 */
function within(
  state: StdinState | Promise<StdinState>,
  ms: number | null,
): StdinState | Promise<StdinState> {
  if (typeof state === 'string' || ms === null) return state;
  return new Promise((resolve, reject) => {
    const timer = HOST_SET_TIMEOUT(() => resolve('none'), Math.max(ms, ANSWER_MS));
    state.then(resolve, reject).finally(() => HOST_CLEAR_TIMEOUT(timer));
  });
}

/** The dispatcher attachment, never a guest PID, selects its physical input. */
export function registerWorkerInput(
  dispatcher: SyncRpcDispatcher,
  context: SyncRpcCallerContext,
  notify: () => void,
  closed?: () => void,
): InputBinding {
  if (!installed.has(dispatcher)) {
    dispatcher.register(METHOD, (payload, caller) => {
      const binding = caller === undefined ? undefined : inputs.get(caller);
      if (!binding)
        throw Object.assign(new Error('worker stdin: closed caller'), { code: 'EBADF' });
      if (typeof payload !== 'object' || payload === null)
        throw new TypeError('invalid stdin request');
      const request = payload as { op?: unknown; length?: unknown; wait?: unknown; ms?: unknown };
      if (request.op === 'close') {
        binding.dispose();
        return null;
      }
      if (request.op === 'ready') return within(binding.input.ready(), request.ms as number | null);
      if (request.op === 'file') return binding.input.file();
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
  const input = new WorkerInput(notify);
  const binding = {
    input,
    dispose() {
      if (!inputs.delete(context)) return;
      input.close();
      closed?.();
    },
  };
  inputs.set(context, binding);
  return binding;
}

/**
 * fd 0 of a caller blocked on its ring, for the child it waits for: read on the child's demand, the
 * rest stays. `null`: the caller closed it.
 */
export function borrowWorkerInput(caller: SyncRpcCallerContext): {
  read(signal?: AbortSignal, length?: number): Promise<Uint8Array | null>;
  ready(): StdinState | Promise<StdinState>;
  release(): void;
} | null {
  const input = inputs.get(caller)?.input;
  if (input === undefined) return null;
  const release = input.lend();
  return {
    release,
    ready: () => input.ready(),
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
      // JSON has no Infinity: null, no limit.
      const limit = Number.isFinite(ms) ? ms : null;
      return api.ask<StdinState>(METHOD, { op: 'ready', ms: limit }, ms) ?? 'none';
    },
    file: () => api.call(METHOD, { op: 'file' }),
    unwant() {
      api.call(METHOD, { op: 'unwant' });
    },
    close() {
      api.call(METHOD, { op: 'close' });
    },
  };
}
