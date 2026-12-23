// Process control wire frame codec, shared by the kernel manager and the runtime-js process shim.

import { type SignalName, isSignalName } from '@riftydev/io';

/** Chunks one stream may commit; a kernel Worker's drain counts them in a 32-bit word. */
export const MAX_CHUNKS = 0x7fffffff;
export const TOTAL_CHUNK_CEILING = MAX_CHUNKS * 2;

export type WorkerStdioOutputName = 'stdout' | 'stderr';
/** A terminal mode event (`control:tty-mode`): raw, cooked, a process's start or reset. */
export type TtyMode = boolean | 'start' | 'reset';

export interface WorkerStdioOrderFrame {
  readonly kind: 'control:stdio-order';
  readonly stream: WorkerStdioOutputName;
  readonly order: number;
  readonly attestation: string;
}

/** The child's last control frame before its exit message (`sealWorkerControl`). */
export interface WorkerControlSealFrame {
  readonly kind: 'control:sealed';
  readonly attestation: string;
}

/**
 * Wire frame for the shared user-IPC/process-control channel between
 * {@link WorkerProcessHandle} and the worker-side `process` shim
 * (ADR-0045/0225). No version field — parent and child are built together.
 */
export type IpcFrame =
  | { readonly kind: 'ipc:message'; readonly payload: unknown }
  /** The child's fatal error for its parent's runtime (worker_threads `'error'`); opaque here. */
  | { readonly kind: 'ipc:error'; readonly payload: unknown }
  | { readonly kind: 'ipc:tty-resize'; readonly cols: number; readonly rows: number }
  | { readonly kind: 'ipc:disconnect' }
  /** For the receiving process, or for descendant `pid` its realm hosts. */
  /** `dying`: `pid`, this realm's process or one below it, ends of it after its descendants. */
  | {
      readonly kind: 'control:signal';
      readonly signal: SignalName;
      readonly pid?: number;
      readonly dying?: true;
    }
  /** The process has no listener for a signal that ends it: end it. */
  | { readonly kind: 'control:self-signal'; readonly signal: SignalName }
  /** The signals the process has a listener for, as `signalBit`s; others get the default action. */
  | { readonly kind: 'control:caught-signals'; readonly mask: number }
  | { readonly kind: 'control:self-exit'; readonly code: number }
  | { readonly kind: 'control:peer-closing' }
  | {
      readonly kind: 'control:kill-tree';
      readonly pid: number;
      readonly signal: string;
      /** The receiving realm ends with this kill: release, never terminate (ADR-0548). */
      readonly cascade: boolean;
    }
  | WorkerControlSealFrame
  | WorkerStdioOrderFrame
  /**
   * A process on the terminal (ADR-0619): `start` (Node saves the mode at its start), its
   * `setRawMode` (`raw` true/false); with `pid`, relayed from that descendant; `reset`: `pid`
   * ended restoring its start mode (Node's ResetStdio).
   */
  | { readonly kind: 'control:tty-mode'; readonly raw: TtyMode; readonly pid?: number }
  | {
      readonly kind: 'control:listening';
      readonly ports: readonly number[];
      readonly previewScope?: string;
    };

export function positivePid(value: unknown, owner: string): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) {
    throw new TypeError(`${owner} must be a positive safe integer PID`);
  }
  return value as number;
}

export function rpcRecord(
  value: unknown,
  fields: readonly string[],
  owner: string,
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${owner} payload must be an object`);
  }
  const record = value as Record<string, unknown>;
  const keys = Reflect.ownKeys(record);
  if (
    keys.length !== fields.length ||
    fields.some((field) => !Object.prototype.hasOwnProperty.call(record, field))
  ) {
    throw new TypeError(`${owner} payload must contain exactly ${fields.join(', ')}`);
  }
  return record;
}

export function ttyDimension(value: number, name: 'cols' | 'rows'): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`TTY ${name} must be a positive safe integer; received ${value}`);
  }
  return value;
}

export function signalMask(mask: unknown): number {
  if (!Number.isInteger(mask) || (mask as number) < 0 || (mask as number) > 0x7fffffff) {
    throw new RangeError('process control caught signals must be a 31-bit mask');
  }
  return mask as number;
}

export function controlSignal(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError('process control signal must be a non-empty string');
  }
  return value;
}

function signalOf(value: unknown): SignalName {
  if (!isSignalName(value)) throw new TypeError('process control signal must name a signal');
  return value;
}

export function controlExitCode(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > 255) {
    throw new RangeError('process control exit code must be an unsigned byte');
  }
  return value as number;
}

export function listeningPorts(value: unknown): number[] {
  if (
    !Array.isArray(value) ||
    value.some(
      (port) => !Number.isSafeInteger(port) || (port as number) <= 0 || (port as number) > 65_535,
    ) ||
    new Set(value).size !== value.length
  ) {
    throw new TypeError('process listening ports must be unique valid TCP ports');
  }
  return [...(value as number[])];
}

export function exactRecord(
  value: unknown,
  fields: readonly string[],
  owner: string,
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${owner} must be an object`);
  }
  const record = value as Record<string, unknown>;
  const keys = Reflect.ownKeys(record);
  if (
    keys.length !== fields.length ||
    fields.some((field) => !Object.prototype.hasOwnProperty.call(record, field))
  ) {
    throw new TypeError(`${owner} must contain exactly ${fields.join(', ')}`);
  }
  return record;
}

export function decodeWorkerControlSealFrame(value: unknown): WorkerControlSealFrame {
  const record = exactRecord(value, ['kind', 'attestation'], 'Worker control seal');
  if (record.kind !== 'control:sealed')
    throw new TypeError('Worker control seal has an invalid kind');
  if (typeof record.attestation !== 'string') {
    throw new TypeError('Worker control seal has an invalid attestation');
  }
  return { kind: record.kind, attestation: record.attestation };
}

export function decodeWorkerStdioOrderFrame(value: unknown): WorkerStdioOrderFrame {
  const record = exactRecord(
    value,
    ['kind', 'stream', 'order', 'attestation'],
    'Worker stdio order witness',
  );
  if (record.kind !== 'control:stdio-order') {
    throw new TypeError('Worker stdio order witness has an invalid kind');
  }
  if (record.stream !== 'stdout' && record.stream !== 'stderr') {
    throw new TypeError('Worker stdio order witness has an invalid stream');
  }
  if (
    typeof record.order !== 'number' ||
    !Number.isSafeInteger(record.order) ||
    record.order < 0 ||
    record.order >= TOTAL_CHUNK_CEILING
  ) {
    throw new RangeError('Worker stdio order witness has an invalid order');
  }
  if (typeof record.attestation !== 'string') {
    throw new TypeError('Worker stdio order witness has an invalid attestation');
  }
  return {
    kind: record.kind,
    stream: record.stream,
    order: record.order,
    attestation: record.attestation,
  };
}

export function decodeIpcFrame(value: unknown): IpcFrame {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('process control frame must be an object');
  }
  const kind = (value as Record<string, unknown>).kind;
  if (typeof kind !== 'string') throw new TypeError('process control frame kind must be a string');
  const fields = (names: readonly string[]): Record<string, unknown> =>
    rpcRecord(value, ['kind', ...names], 'process control frame');
  switch (kind) {
    case 'ipc:message':
    case 'ipc:error': {
      const record = fields(['payload']);
      return { kind, payload: record.payload };
    }
    case 'ipc:tty-resize': {
      const record = fields(['cols', 'rows']);
      return {
        kind,
        cols: ttyDimension(record.cols as number, 'cols'),
        rows: ttyDimension(record.rows as number, 'rows'),
      };
    }
    case 'ipc:disconnect':
    case 'control:peer-closing':
      fields([]);
      return { kind };
    case 'control:signal': {
      const has = (name: string) => Object.prototype.hasOwnProperty.call(value, name);
      const dying = has('dying');
      const relayed = dying || has('pid');
      const record = fields(['signal', ...(relayed ? ['pid'] : []), ...(dying ? ['dying'] : [])]);
      const signal = signalOf(record.signal);
      if (!relayed) return { kind, signal };
      const pid = positivePid(record.pid, 'process control signal pid');
      if (!dying) return { kind, signal, pid };
      if (record.dying !== true) throw new TypeError('process control dying must be true');
      return { kind, signal, pid, dying: true };
    }
    case 'control:self-signal':
      return { kind, signal: signalOf(fields(['signal']).signal) };
    case 'control:caught-signals':
      return { kind, mask: signalMask(fields(['mask']).mask) };
    case 'control:self-exit': {
      const record = fields(['code']);
      return { kind, code: controlExitCode(record.code) };
    }
    case 'control:kill-tree': {
      const record = fields(['pid', 'signal', 'cascade']);
      if (typeof record.cascade !== 'boolean') {
        throw new TypeError('process control cascade must be a boolean');
      }
      return {
        kind,
        pid: positivePid(record.pid, 'process control target'),
        signal: controlSignal(record.signal),
        cascade: record.cascade,
      };
    }
    case 'control:tty-mode': {
      const relayed = Object.prototype.hasOwnProperty.call(value, 'pid');
      const record = fields(relayed ? ['raw', 'pid'] : ['raw']);
      const raw = record.raw;
      if (typeof raw !== 'boolean' && raw !== 'start' && !(relayed && raw === 'reset')) {
        throw new TypeError('process control tty mode must be a boolean, start or a relayed reset');
      }
      return relayed
        ? { kind, raw, pid: positivePid(record.pid, 'process control tty mode pid') }
        : { kind, raw };
    }
    case 'control:stdio-order':
      return decodeWorkerStdioOrderFrame(value);
    case 'control:sealed':
      return decodeWorkerControlSealFrame(value);
    case 'control:listening': {
      const hasScope = Object.prototype.hasOwnProperty.call(value, 'previewScope');
      const record = fields(hasScope ? ['ports', 'previewScope'] : ['ports']);
      const previewScope =
        record.previewScope === undefined ? undefined : controlSignal(record.previewScope);
      return {
        kind,
        ports: listeningPorts(record.ports),
        ...(previewScope === undefined ? {} : { previewScope }),
      };
    }
    default:
      throw new TypeError(`unknown process control frame kind ${kind}`);
  }
}
