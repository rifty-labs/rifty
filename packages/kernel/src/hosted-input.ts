/**
 * fd 0 of a hosted child. The pipe is the host's, which answers the child's reads: what the creator
 * wrote is there while it is blocked. A terminal behind it stays the creator's, asked on demand.
 */

import { type StdinState, deferTask } from '@riftydev/io';
import type { SyncRpcCallerContext, SyncRpcDispatcher } from './ipc/sync-dispatch.ts';
import { registerWorkerInput } from './worker-stdin-rpc.ts';
import {
  WORKER_INPUT_CAPACITY,
  type WorkerInput,
  type WorkerInputSource,
  copyOf,
  inputError,
  isFile,
} from './worker-stdin.ts';

export type InputToHost =
  | { readonly type: 'write'; readonly bytes: Uint8Array }
  | { readonly type: 'end' }
  | { readonly type: 'source'; readonly attached: boolean; readonly file?: boolean }
  /** The answer to one `poll`; `undefined`: the source failed. */
  | { readonly type: 'polled'; readonly state: StdinState | undefined }
  /** The answer to one `want`; `undefined`: the source failed. */
  | {
      readonly type: 'sourced';
      readonly bytes: Uint8Array | null | undefined;
      readonly file?: boolean;
    };

export type InputToCreator =
  | { readonly type: 'room'; readonly bytes: number }
  | { readonly type: 'input-closed' }
  | { readonly type: 'poll' }
  | { readonly type: 'want'; readonly length: number }
  | { readonly type: 'unwant' };

const canceled = (): Error =>
  Object.assign(new Error('write ECANCELED'), {
    code: 'ECANCELED',
    errno: -125,
    syscall: 'write',
  });

/** The creator's end, a {@link WorkerInput} to its `ChildProcess`. */
export class HostedInput implements Pick<WorkerInput, 'write' | 'end' | 'attach'> {
  readonly #tell: (frame: InputToHost) => void;
  /**
   * Sent and not yet in the host's pipe is bounded too: within it a write completes in its call, its
   * creator blocked after it or not. Node's pipe takes 146,000 bytes at once, not 160,000.
   */
  #room = 2 * WORKER_INPUT_CAPACITY;
  #over = false;
  #write: { bytes: Uint8Array; readonly done: (error?: Error | null) => void } | null = null;
  #source: { from: WorkerInputSource; fail(error: unknown): void; file?: boolean } | null = null;
  #pull: AbortController | null = null;

  constructor(tell: (frame: InputToHost) => void) {
    this.#tell = tell;
  }

  accept(frame: InputToCreator): void {
    if (frame.type === 'input-closed') this.close();
    else if (frame.type === 'unwant') this.#pull?.abort();
    else if (frame.type === 'poll') void this.#poll();
    else if (frame.type === 'want') void this.#ask(frame.length);
    else {
      this.#room += frame.bytes;
      this.#send();
    }
  }

  write(bytes: Uint8Array, done: (error?: Error | null) => void): void {
    if (this.#over) {
      done(inputError('EPIPE'));
      return;
    }
    if (this.#write !== null) throw new Error('worker stdin: concurrent writer');
    this.#write = { bytes, done };
    this.#send();
  }

  /** With a write under way its stream was destroyed: the rest is not sent, and the write fails. */
  end(): void {
    if (this.#over) return;
    this.#over = true;
    this.#tell({ type: 'end' });
    const write = this.#write;
    this.#write = null;
    if (write) deferTask(() => write.done(canceled()));
  }

  attach(source: WorkerInputSource, fail: (error: unknown) => void): () => void {
    if (this.#over) throw inputError('EBADF');
    if (this.#source) throw new Error('worker stdin: second source');
    const attached = { from: source, fail };
    this.#source = attached;
    this.#tell({ type: 'source', attached: true, file: source.file });
    return () => {
      if (this.#source !== attached) return;
      this.#source = null;
      this.#pull?.abort();
      this.#tell({ type: 'source', attached: false });
    };
  }

  close(): void {
    this.#over = true;
    this.#source = null;
    this.#pull?.abort();
    const write = this.#write;
    this.#write = null;
    write?.done(inputError('EPIPE'));
  }

  #send(): void {
    const write = this.#write;
    if (!write) return;
    const count = Math.min(this.#room, write.bytes.length);
    if (count > 0) {
      this.#tell({ type: 'write', bytes: copyOf(write.bytes, 0, count) });
      this.#room -= count;
      write.bytes = write.bytes.subarray(count);
    }
    if (write.bytes.length > 0) return;
    this.#write = null;
    write.done();
  }

  async #poll(): Promise<void> {
    let state: StdinState | undefined;
    try {
      state = this.#source ? await this.#source.from.ready?.() : 'none';
    } catch {
      // Told as a failure.
    }
    this.#tell({ type: 'polled', state });
  }

  async #ask(length: number): Promise<void> {
    const source = this.#source;
    const pull = new AbortController();
    this.#pull = pull;
    try {
      const bytes = (await source?.from.read(pull.signal, length)) ?? null;
      if (bytes && source) source.file ??= isFile(source.from);
      const file = source?.file;
      this.#tell({ type: 'sourced', bytes: bytes && copyOf(bytes, 0, bytes.length), file });
    } catch (error) {
      this.#tell({ type: 'sourced', bytes: undefined });
      if (pull.signal.aborted || this.#source !== source) return;
      this.#source = null;
      source?.fail(error);
    }
  }
}

/** The host's end: the pipe of the child on `context`, filled by its creator's frames. */
export function hostInput(
  dispatcher: SyncRpcDispatcher,
  context: SyncRpcCallerContext,
  notify: () => void,
  tell: (frame: InputToCreator) => void,
): { accept(frame: InputToHost): void; dispose(): void } {
  let closed = false;
  /** The one question at the creator, and all who ask meanwhile. */
  let polling: Promise<StdinState> | undefined;
  let polled: ((state: StdinState | undefined) => void) | undefined;
  const { input, dispose } = registerWorkerInput(dispatcher, context, notify, () => {
    closed = true;
    polled?.('none');
    tell({ type: 'input-closed' });
  });
  const queue: (Uint8Array | null)[] = [];
  let writing = false;
  const fill = (): void => {
    while (!writing && !closed) {
      const bytes = queue.shift();
      if (bytes === null) input.end();
      if (!bytes) return;
      writing = true;
      // The loop goes on where the pipe takes it at once: a call each would run out of stack.
      let waited = false;
      input.write(bytes, (error) => {
        writing = false;
        if (error) return;
        tell({ type: 'room', bytes: bytes.length });
        if (waited) fill();
      });
      waited = true;
    }
  };
  let sourced: ((bytes: Uint8Array | null | undefined) => void) | undefined;
  let detach: (() => void) | undefined;
  let attached: { file?: boolean } = {};
  const source: WorkerInputSource = {
    read: (signal, length) =>
      new Promise((resolve, reject) => {
        sourced = (bytes) =>
          bytes === undefined ? reject(new Error('worker stdin: source failed')) : resolve(bytes);
        signal.addEventListener('abort', () => tell({ type: 'unwant' }), { once: true });
        tell({ type: 'want', length });
      }),
    ready() {
      polling ??= new Promise((resolve, reject) => {
        polled = (state) => {
          polling = undefined;
          polled = undefined;
          if (state === undefined) reject(new Error('worker stdin: source failed'));
          else resolve(state);
        };
        tell({ type: 'poll' });
      });
      return polling;
    },
  };
  return {
    dispose,
    accept(frame) {
      if (closed) return;
      if (frame.type === 'sourced') {
        attached.file = frame.file;
        sourced?.(frame.bytes);
      } else if (frame.type === 'polled') polled?.(frame.state);
      else if (frame.type === 'source') {
        detach?.();
        // What the pipe itself holds is the answer now.
        polled?.('none');
        const from = { ...source, file: frame.file };
        attached = from;
        detach = frame.attached ? input.attach(from, () => {}) : undefined;
      } else {
        queue.push(frame.type === 'end' ? null : frame.bytes);
        fill();
      }
    },
  };
}
