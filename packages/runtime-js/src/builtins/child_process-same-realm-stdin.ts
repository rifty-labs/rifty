/** The same-realm child's fd 0: a `child_process` pipe its parent writes into. */
import { type Duplex, NotImplementedError, type Writable, unpooledCopy } from '@riftydev/io';
import type { SameRealmParent } from './child_process-owner.ts';
import { stopStdinOnPause } from './process-stdin-reader.ts';

/** Fresh child_process socket pair on Linux Node 24.16.0. Measured by
 * same-realm-stdin-cancel.case.ts on either side of the first short write.
 * Admission is independent of the JS streams' high water marks. */
const PIPE_CAPACITY = 146_176;
type WriteDone = (error?: Error | null) => void;
const pipeError = (code: 'EPIPE' | 'ECANCELED') =>
  Object.assign(new Error(`write ${code}`), {
    code,
    errno: code === 'EPIPE' ? -32 : -125,
    syscall: 'write',
  });

/** Writable serializes requests. Only the current suffix still belongs to its writer. */
export class SameRealmStdinPipe {
  readonly writable: Writable;
  readonly #pending: Uint8Array[] = [];
  #remaining = PIPE_CAPACITY;
  #blocked?: { bytes: Uint8Array; done: WriteDone };
  #child?: Duplex;
  #schedule?: () => void;
  readonly #mode: 'pipe' | 'inherit' | 'ignore';
  #referenced = true;
  #reading = false;
  #ended = false;
  #detached = false;
  #killed = false;
  readonly #parent: SameRealmParent;

  constructor(
    Writable: typeof import('@riftydev/io').Writable,
    parent: SameRealmParent,
    mode: 'pipe' | 'inherit' | 'ignore',
  ) {
    this.#mode = mode;
    this.#ended = mode === 'ignore';
    this.#parent = parent;
    const tick = (parent.process as { nextTick(fn: () => void): void }).nextTick;
    this.writable = new Writable({
      emitClose: false,
      write: (chunk: Uint8Array, _encoding: string, done: WriteDone) => {
        if (this.#detached) return done(this.#killed ? null : pipeError('EPIPE'));
        this.#admit(chunk, done);
        this.#schedule?.();
      },
      final: (done: WriteDone) => {
        this.#ended = true;
        this.#schedule?.();
        done();
      },
      destroy: (err: Error | null, done: WriteDone) => {
        this.#ended = true;
        const request = this.#blocked;
        this.#blocked = undefined;
        this.#schedule?.();
        done(err);
        tick(() => {
          request?.done(pipeError('ECANCELED'));
          tick(() => this.writable.emit('close'));
        });
      },
    } as unknown as ConstructorParameters<typeof Writable>[0]);
  }

  #admit(bytes: Uint8Array, done: WriteDone): void {
    const accepted = Math.min(bytes.byteLength, this.#remaining);
    if (accepted > 0) {
      this.#pending.push(unpooledCopy(bytes.subarray(0, accepted)));
      this.#remaining -= accepted;
    }
    if (accepted === bytes.byteLength) done();
    else this.#blocked = { bytes: bytes.subarray(accepted), done };
  }

  attach(tick: (run: () => void) => void, Duplex: typeof import('@riftydev/io').Duplex): Duplex {
    this.#schedule = () => {
      if (this.#reading) tick(() => this.#pump());
    };
    this.#child = new Duplex({
      writable: false,
      read: () => {
        if (this.#mode === 'inherit')
          throw new NotImplementedError('child_process.same-realm.stdin.inherit');
        this.#reading = true;
        this.#pump();
      },
    } as ConstructorParameters<typeof Duplex>[0]);
    const input = Object.assign(this.#child, { fd: 0 });
    if (this.#mode === 'ignore') return input;
    stopStdinOnPause(
      input,
      tick,
      () => this.#reading,
      () => {
        this.#reading = false;
      },
    );
    return Object.assign(input, {
      ref: () => {
        this.#referenced = true;
        return input;
      },
      unref: () => {
        this.#referenced = false;
        return input;
      },
    });
  }

  #pump(): void {
    const child = this.#child;
    if (!child || child.destroyed) return;
    while (this.#reading && this.#pending.length) {
      const head = this.#pending[0]!;
      const bytes = head.subarray(0, 65536);
      if (bytes.length === head.length) this.#pending.shift();
      else this.#pending[0] = head.subarray(bytes.length);
      this.#remaining += bytes.length;
      if (!child.push(bytes)) this.#reading = false;
      if (this.#detached || child.destroyed) return;
      const request = this.#blocked;
      if (request) {
        this.#blocked = undefined;
        this.#parent.deliverInline(() => this.#admit(request.bytes, request.done));
      }
    }
    if (this.#ended && this.#pending.length === 0) {
      this.#reading = false;
      child.push(null);
    }
  }

  /** `killed`: until its parent hears of the death its socket takes what is written (ADR-0749). */
  detach(killed = false): void {
    this.#killed ||= killed && !this.#detached;
    this.#detached = true;
    this.#child = undefined;
    this.#pending.length = 0;
    this.#schedule = undefined;
    const request = this.#blocked;
    this.#blocked = undefined;
    if (request) this.#parent.deliverInline(() => request.done(pipeError('EPIPE')));
  }

  isActive(): boolean {
    return this.#referenced && this.#reading && !this.#ended && !this.#child?.destroyed;
  }
}
