/** The table's rows on the wire and as `ps` prints them. */

import { processName } from '@riftydev/io/internal/primitives';
import { positivePid, rpcRecord } from './process-control-frame.ts';
import type { ProcessSnapshot } from './process-handle.ts';

export function rpcString(value: unknown, owner: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError(`${owner} must be a non-empty string`);
  }
  return value;
}

export function decodeProcessSnapshot(value: unknown): ProcessSnapshot[] {
  if (!Array.isArray(value)) throw new TypeError('process.snapshot reply must be an array');
  const seen = new Set<number>();
  return value.map((entry) => {
    const record = rpcRecord(entry, ['pid', 'ppid', 'command'], 'process.snapshot row');
    const pid = positivePid(record.pid, 'process.snapshot pid');
    if (seen.has(pid)) throw new TypeError(`process.snapshot contains duplicate PID ${pid}`);
    seen.add(pid);
    if (!Number.isSafeInteger(record.ppid) || (record.ppid as number) < 0) {
      throw new TypeError('process.snapshot ppid must be a non-negative safe integer');
    }
    return {
      pid,
      ppid: record.ppid as number,
      command: rpcString(record.command, 'process.snapshot command'),
    };
  });
}

export function formatProcessSnapshot(
  args: readonly string[],
  rows: readonly ProcessSnapshot[],
): string | null {
  // procps: a pid column is as wide as the longest pid, five at least.
  const width = rows.reduce((max, { pid }) => Math.max(max, String(pid).length), 5);
  const cell = (value: string | number): string => String(value).padStart(width);
  if (args.length === 0) {
    return [
      `${cell('PID')} TTY          TIME CMD`,
      ...rows.map(({ pid, command }) => `${cell(pid)} ?        00:00:00 ${processName(command)}`),
      '',
    ].join('\n');
  }
  if (args.length === 3 && args[0] === '-A' && args[1] === '-o' && args[2] === 'ppid,pid') {
    return [
      `${cell('PPID')} ${cell('PID')}`,
      ...rows.map(({ ppid, pid }) => `${cell(ppid)} ${cell(pid)}`),
      '',
    ].join('\n');
  }
  return null;
}
