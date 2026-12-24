import type {
  SyncRpcCallerContext,
  SyncRpcDispatcher,
  SyncRpcHandler,
} from './ipc/sync-dispatch.ts';
import type { KernelStdioInputReader, KernelSyncApi } from './shared-globals.ts';
import { WorkerInput } from './worker-stdin.ts';

const METHOD = 'kernel.stdin';
/** The one request with bytes, so the one binary frame. */
const GIVE_BACK = { decodeBinaryRequest: (bytes: Uint8Array) => ({ op: 'giveBack', bytes }) };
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
    const serve: SyncRpcHandler = (payload, caller) => {
      const binding = caller === undefined ? undefined : inputs.get(caller);
      if (!binding)
        throw Object.assign(new Error('worker stdin: closed caller'), { code: 'EBADF' });
      if (typeof payload !== 'object' || payload === null)
        throw new TypeError('invalid stdin request');
      const request = payload as {
        op?: unknown;
        length?: unknown;
        wait?: unknown;
        keep?: unknown;
        bytes?: unknown;
      };
      if (request.op === 'close') {
        binding.dispose();
        return null;
      }
      if (request.op === 'unwant') {
        binding.input.unwant();
        return null;
      }
      if (request.op === 'giveBack' && request.bytes instanceof Uint8Array) {
        binding.input.giveBack(request.bytes);
        return null;
      }
      if (
        request.op !== 'read' ||
        typeof request.length !== 'number' ||
        typeof request.wait !== 'boolean'
      ) {
        throw new TypeError('invalid stdin read');
      }
      return binding.input.read(request.length, request.wait, request.keep === true);
    };
    dispatcher.register(METHOD, serve, GIVE_BACK);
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

export function workerInputReader(api: KernelSyncApi): KernelStdioInputReader {
  return {
    read(length, wait, keep = false) {
      const result = api.call(METHOD, { op: 'read', length, wait, keep });
      if (result !== null && !(result instanceof Uint8Array))
        throw new TypeError('invalid stdin reply');
      return result;
    },
    unwant() {
      api.call(METHOD, { op: 'unwant' });
    },
    giveBack(bytes) {
      api.callBinary(METHOD, bytes);
    },
    close() {
      api.call(METHOD, { op: 'close' });
    },
  };
}
