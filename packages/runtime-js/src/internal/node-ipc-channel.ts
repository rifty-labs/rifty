import { EventEmitter, NotImplementedError } from '@riftydev/io';
import { type NodeIpcSerialization, encodeNodeIpcMessage } from './node-ipc-serialization.ts';
import { invalidArgType } from './node-received.ts';

/** What keeps the channel's process alive while referenced. */
interface IpcHold {
  ref(): void;
  unref(): void;
}

/** Node's `process.channel` / `subprocess.channel`: counted by listeners until `ref()` or `unref()` is called. */
class Control extends EventEmitter {
  readonly #hold: IpcHold;
  #refs = 0;
  #refExplicitlySet = false;

  constructor(hold: IpcHold) {
    super();
    this.#hold = hold;
  }

  refCounted(): void {
    if (++this.#refs === 1 && !this.#refExplicitlySet) this.#hold.ref();
  }

  unrefCounted(): void {
    if (--this.#refs !== 0 || this.#refExplicitlySet) return;
    this.#hold.unref();
  }

  ref(): void {
    this.#refExplicitlySet = true;
    this.#hold.ref();
  }

  unref(): void {
    this.#refExplicitlySet = true;
    this.#hold.unref();
  }

  get fd(): never {
    throw new NotImplementedError('child_process.channel.fd');
  }
}

export type NodeIpcChannel = Control;

/** A forking parent's channel: it holds the parent until `unref()` or the disconnect. */
export function parentIpcChannel(hold: IpcHold): NodeIpcChannel {
  hold.ref();
  return new Control(hold);
}

/** Node's `_forkChild`: the hold follows meta-listeners, so every way to add a listener counts. */
export function childIpcChannel(process: EventEmitter, hold: IpcHold): NodeIpcChannel {
  const control = new Control(hold);
  const counts = (event: unknown) => event === 'message' || event === 'disconnect';
  process.on('newListener', (event: unknown) => {
    if (counts(event)) control.refCounted();
  });
  process.on('removeListener', (event: unknown) => {
    if (counts(event)) control.unrefCounted();
  });
  return control;
}

/** One end of a channel, as `sendNodeIpc` uses it. */
interface IpcEnd {
  readonly owner: 'process' | 'child_process';
  readonly connected: boolean;
  /** `null`: a raw port that clones what it is given. */
  readonly serialization: NodeIpcSerialization | null;
  /** The other end closed the pipe, though its disconnect was not reported yet. */
  readonly peerClosed: boolean;
  /** `false`: the peer is gone. */
  post(payload: unknown): boolean;
  /** The sending process's `nextTick`. */
  tick(run: () => void): void;
  emitError(error: Error): void;
}

/** Node's `target.send(message[, sendHandle[, options]][, callback])`. */
export function sendNodeIpc(end: IpcEnd, args: readonly unknown[]): boolean {
  let [message, handle, options, callback] = args;
  if (typeof handle === 'function') {
    callback = handle;
    handle = undefined;
  } else if (typeof options === 'function') {
    callback = options;
  } else if (
    options !== undefined &&
    (options === null || typeof options !== 'object' || Array.isArray(options))
  ) {
    throw invalidArgType('"options" argument', 'of type object', options);
  }
  const done = typeof callback === 'function' ? (callback as (error: Error | null) => void) : null;
  if (end.connected) {
    const { serialization } = end;
    const payload = serialization === null ? message : encodeNodeIpcMessage(message, serialization);
    if (handle) refuseHandle(end.owner, handle);
    if (end.peerClosed) {
      if ((options as { swallowErrors?: unknown } | undefined)?.swallowErrors) return true;
      const error = Object.assign(new Error('write EPIPE'), {
        errno: -32,
        code: 'EPIPE',
        syscall: 'write',
      });
      end.tick(() => (done ? done(error) : end.emitError(error)));
      return true;
    }
    if (end.post(payload)) {
      if (done) end.tick(() => done(null));
      return true;
    }
  }
  const error = Object.assign(new Error('Channel closed'), { code: 'ERR_IPC_CHANNEL_CLOSED' });
  end.tick(() => (done ? done(error) : end.emitError(error)));
  return false;
}

/** Node's `disconnect()` on a closed channel: `'error'`, inside the call. */
export function ipcDisconnected(): Error {
  return Object.assign(new Error('IPC channel is already disconnected'), {
    code: 'ERR_IPC_DISCONNECTED',
  });
}

/** Sockets and servers are Node's sendable handles, each an emitter; no realm can adopt another's. */
function refuseHandle(owner: string, handle: unknown): never {
  if (handle instanceof EventEmitter) throw new NotImplementedError(`${owner}.send.handle`);
  throw Object.assign(new TypeError('This handle type cannot be sent'), {
    code: 'ERR_INVALID_HANDLE_TYPE',
  });
}
