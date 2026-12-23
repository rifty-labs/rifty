/**
 * `child_process.execSync` (ADR-0011 phase 3).
 *
 * Own module so `child_process.ts` stays structure-by-concept; holds the
 * SAB-vs-loud-throw branch for synchronous child execution.
 */

import { Buffer, NotImplementedError, unpooledCopy } from '@riftydev/io';
import { getKernelWorkerUrl, isSabIpcSupported, readKernelSyncApi } from '@riftydev/kernel';
import { assertGuestAlive } from '@riftydev/kernel/internal';
import { invalidArgTypeMessage } from '../internal/node-received.ts';
import { bytesToBase64 } from '../ipc/fs-rpc-protocol.ts';
import { requireNodeProcessContext, snapshotProcessEnv } from './process-context.ts';

export interface ExecSyncOptions {
  readonly cwd?: string;
  readonly env?: Record<string, string | undefined>;
  readonly encoding?: string;
  readonly maxBuffer?: number;
  readonly input?: string | ArrayBufferView | null;
  readonly stdio?: string | readonly unknown[];
}

/** Resolve Node's omitted cwd/env defaults without sharing mutable parent state. */
export function resolveExecSyncOptions(
  opts: ExecSyncOptions | undefined,
  parentEnv: Readonly<Record<string, string | undefined>>,
  parentCwd: string,
): ExecSyncOptions {
  return {
    ...(opts ?? {}),
    cwd: opts?.cwd ?? parentCwd,
    env: snapshotProcessEnv(opts?.env ?? parentEnv),
  };
}

/** Node validates input even when fd 0 will not consume it. */
function stdinOptions({ stdio, input, encoding }: ExecSyncOptions) {
  const fd: unknown = typeof stdio === 'string' ? stdio : stdio?.[0];
  let bytes: Uint8Array | undefined;
  if (typeof input === 'string') {
    if (input) bytes = Buffer.from(input, encoding as BufferEncoding);
  } else if (ArrayBuffer.isView(input)) {
    bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  } else if (input) {
    throw Object.assign(
      new TypeError(
        invalidArgTypeMessage(
          'options.stdio[0]',
          ['Buffer', 'TypedArray', 'DataView', 'string'],
          input,
        ),
      ),
      { code: 'ERR_INVALID_ARG_TYPE' },
    );
  }
  if (fd === 'ignore') return {};
  if (fd != null && fd !== 'pipe' && !(typeof fd === 'number' && fd < 0)) {
    return { stdinBase64: null };
  }
  return bytes ? { stdinBase64: bytesToBase64(bytes) } : {};
}

/**
 * `execSync` — Node-compatible synchronous child execution.
 *
 * Inside a kernel-spawned Worker (sync API published), routes through the sync
 * RPC hook: the parent dispatcher spawns a fresh Worker for the child and
 * `Atomics.wait`s to block this realm until stdout is captured — the only path
 * that truly blocks the caller (ADR-0011 §Decision).
 *
 * Otherwise (no SAB IPC, no `setKernelWorkerUrl`, or main realm where
 * `Atomics.wait` would freeze the page) throws `NotImplementedError`. The old
 * in-realm `new Function(...)` fallback was a silent stub — ran user code in
 * the parent realm with no exit code, stdio isolation, or PID while posing as a
 * child. Replaced by a loud throw per CLAUDE.md "no silent stubs" + 2026-05-27
 * review item #2 (`docs/follow-ups-architecture-review-2026-05-27.md`).
 */
export function execSync(
  cmd: string,
  opts?: ExecSyncOptions & { readonly encoding?: 'buffer' },
): Uint8Array;
export function execSync(cmd: string, opts?: ExecSyncOptions): Uint8Array | string;
export function execSync(cmd: string, opts?: ExecSyncOptions): Uint8Array | string {
  assertGuestAlive();
  const api = readKernelSyncApi();
  if (api !== null && isSabIpcSupported() && getKernelWorkerUrl() !== null) {
    const parent = requireNodeProcessContext('execSync');
    const options = resolveExecSyncOptions(opts, parent.env, parent.cwd);
    const stdout = api.call('execSync', {
      cmd,
      opts: { cwd: options.cwd, env: options.env, ...stdinOptions(options) },
    });
    // ADR-0084 #23: the kernel returns the child's stdout as raw bytes over a
    // binary frame (Node returns a Buffer by default). No re-encode — the old
    // string path mangled non-UTF-8 stdout to U+FFFD.
    if (!(stdout instanceof Uint8Array)) {
      throw new TypeError(
        `execSync: kernel returned non-bytes stdout (${typeof stdout}); the v2 binary frame should always produce a Uint8Array`,
      );
    }
    // Node's spawnSync: any `encoding` but `'buffer'` decodes stdout.
    // Node's spawnSync output is native: never the pool.
    const out = unpooledCopy(stdout);
    const encoding = options.encoding;
    return encoding && encoding !== 'buffer' ? out.toString(encoding as BufferEncoding) : out;
  }
  throw new NotImplementedError(
    'child_process.execSync',
    'requires SharedArrayBuffer + cross-origin isolation (COOP/COEP) and a SAB-capable kernel Worker realm. ' +
      'Check the page is `crossOriginIsolated === true`, `isSabIpcSupported()` is true, and that the host called ' +
      '`setKernelWorkerUrl(...)` so kernel-spawned Workers can resolve. The previous in-realm fallback was a ' +
      'silent stub (CLAUDE.md "no silent stubs" / 2026-05-27 audit item #2).',
  );
}
