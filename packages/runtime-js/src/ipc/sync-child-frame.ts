/**
 * The `'execSync'` exchange between a program blocked in `spawnSync`/`execFileSync`/`execSync` and
 * the realm that answers its ring (ADR-0595 §6): binary calls carry `input`, one JSON call starts
 * the child, `null` calls ask for more. Each reply is one {@link SyncChildFrame}.
 */
import type { NodeEntryTerminalBootstrap } from '../builtins/node-entry-runtime-config.ts';

export const SYNC_CHILD = 'execSync';

export interface SyncChildRequest {
  readonly file: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly stdin: 'input' | 'inherit' | 'ignore';
  /** The binary calls just before this one that are its `input`. */
  readonly inputParts: number;
  /** fds 1 and 2: `live` output is replied as it comes, `pipe` when a frame is full or at the end. */
  readonly output: readonly [SyncChildOutput, SyncChildOutput];
  readonly terminal?: NodeEntryTerminalBootstrap;
  /** ms; 0: none. */
  readonly timeout: number;
  /** Bytes of both pipes together, as libuv's; 0: no bound. */
  readonly maxBuffer: number;
  readonly killSignal: string;
}

export type SyncChildOutput = 'pipe' | 'live' | 'ignore';

export interface SyncChildEnd {
  readonly pid: number;
  readonly status: number | null;
  readonly signal: string | null;
  readonly error?: 'ENOENT' | 'EACCES' | 'ETIMEDOUT' | 'ENOBUFS' | 'EPIPE';
}

export interface SyncChildFrame {
  readonly chunks: readonly { readonly fd: 1 | 2; readonly bytes: Uint8Array }[];
  /** Absent: ask again. */
  readonly end?: SyncChildEnd;
}

/** `u32LE` head length, head JSON, the chunks' bytes. */
export function encodeSyncChildFrame({ chunks, end }: SyncChildFrame): Uint8Array {
  const head = new TextEncoder().encode(
    JSON.stringify({ chunks: chunks.map(({ fd, bytes }) => [fd, bytes.length]), end }),
  );
  let at = 4 + head.length;
  const frame = new Uint8Array(chunks.reduce((size, { bytes }) => size + bytes.length, at));
  new DataView(frame.buffer).setUint32(0, head.length, true);
  frame.set(head, 4);
  for (const { bytes } of chunks) {
    frame.set(bytes, at);
    at += bytes.length;
  }
  return frame;
}

export function decodeSyncChildFrame(reply: unknown): SyncChildFrame {
  if (!(reply instanceof Uint8Array)) throw new TypeError('sync child: invalid reply');
  let at = 4 + new DataView(reply.buffer, reply.byteOffset).getUint32(0, true);
  const { chunks, end } = JSON.parse(new TextDecoder().decode(reply.subarray(4, at))) as {
    chunks: [1 | 2, number][];
    end?: SyncChildEnd;
  };
  return {
    chunks: chunks.map(([fd, length]) => {
      const bytes = reply.subarray(at, at + length);
      at += length;
      return { fd, bytes };
    }),
    ...(end === undefined ? {} : { end }),
  };
}
