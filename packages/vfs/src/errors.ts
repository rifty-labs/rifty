import type { VfsErrorCode } from './types.ts';

// io's realm record (`io/src/realm-record.ts`): one per realm, whichever bundle's copy of this module asks.
const RECORD = Symbol.for('rifty.realm.v1');
const HOSTLESS = 'vfs.hostless';
type RealmRecord = Record<PropertyKey, unknown>;
const ErrorCtor = Error as { stackTraceLimit?: unknown };
const { defineProperty, getOwnPropertyDescriptor } = Reflect;
const realmRecord = (): RealmRecord | undefined =>
  (globalThis as { [RECORD]?: RealmRecord })[RECORD];

/**
 * This realm runs no program and no host code: rifty alone reads its `VfsError`s, and only their
 * fields (a sync-RPC reply, a page frame's message) or nothing (a probe). They take no stack frames
 * from here on. For a realm's entry, before its first store call; a loader then refuses to start.
 */
export function markHostlessRealm(): void {
  let record = realmRecord();
  if (record === undefined) {
    record = Object.create(null) as RealmRecord;
    defineProperty(globalThis, RECORD, { value: record });
  }
  record[HOSTLESS] = true;
}

/** Loud where {@link markHostlessRealm} ran: a program's errors there would carry no frames. */
export function assertProgramRealm(): void {
  if (realmRecord()?.[HOSTLESS] === true)
    throw new Error('A program cannot start in a hostless realm (markHostlessRealm)');
}

/** Node's `isErrorStackTraceLimitWritable`: a frozen `Error` keeps its frames, never throws. */
function framesSettable(): boolean {
  const desc = getOwnPropertyDescriptor(ErrorCtor, 'stackTraceLimit');
  return desc !== undefined && desc.writable === true;
}

export class VfsError extends Error {
  readonly code: VfsErrorCode;
  readonly path: string;

  constructor(code: VfsErrorCode, path: string, message?: string, options?: { cause?: unknown }) {
    // Node's `makeNodeErrorForHideStackFrame`: no frames, the limit back before any other code runs.
    if (realmRecord()?.[HOSTLESS] === true && framesSettable()) {
      const limit = ErrorCtor.stackTraceLimit;
      ErrorCtor.stackTraceLimit = 0;
      super(message ?? `${code}: ${path}`, options);
      ErrorCtor.stackTraceLimit = limit;
    } else super(message ?? `${code}: ${path}`, options);
    this.name = 'VfsError';
    this.code = code;
    this.path = path;
  }
}

/** The store-internal signal (ADR-0596): `path` (normalized) is a link the walk must follow. */
export function linkAt(path: string): VfsError {
  return new VfsError('ELINK', path, `ELINK: ${path} is a symbolic link to follow`);
}

/**
 * Validate an `openReadable` window (shared by MemoryVfs and OPFS
 * `chunkedFileStream`). Loud RangeErrors instead of the old silent traps:
 * `chunkSize: 0` looped the pull callback forever (reader hang) and a negative
 * `start` fell into `subarray`'s from-the-end semantics (review 2026-07-05).
 */
export function assertReadWindow(opts?: {
  chunkSize?: number;
  start?: number;
  end?: number;
}): void {
  const { chunkSize, start, end } = opts ?? {};
  if (chunkSize !== undefined && (!Number.isInteger(chunkSize) || chunkSize <= 0)) {
    throw new RangeError(`openReadable chunkSize must be a positive integer; got ${chunkSize}`);
  }
  for (const [name, value] of [
    ['start', start],
    ['end', end],
  ] as const) {
    if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
      throw new RangeError(`openReadable ${name} must be a non-negative integer; got ${value}`);
    }
  }
  if (start !== undefined && end !== undefined && end < start) {
    throw new RangeError(`openReadable window is inverted: start ${start} > end ${end}`);
  }
}

/**
 * Standard error thrown when a feature is intentionally not implemented yet
 * (so the gap is loud, not silent). The `feature` argument should follow
 * `module.method` form (e.g. `'OpfsFsSync.readdirSync'`).
 *
 * Mirrors the `@riftydev/io` `NotImplementedError` shape but lives in `@riftydev/vfs`
 * to keep this layer free of upward dependencies (vfs is below io in the
 * layer diagram; see CLAUDE.md "Hard rules → Architecture").
 */
export class NotImplementedError extends Error {
  readonly feature: string;

  constructor(feature: string, hint?: string) {
    const detail = hint ? ` (${hint})` : '';
    super(`Not implemented: ${feature}${detail}`);
    this.name = 'NotImplementedError';
    this.feature = feature;
  }
}
