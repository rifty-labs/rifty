/** The table's rows on the wire and as `ps` prints them. */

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

export interface ProcessListing {
  readonly stdout: string;
  readonly code: 0 | 1;
}

const COLUMNS: ReadonlySet<string> = new Set(['pid', 'ppid']);

interface ListForm {
  readonly columns: readonly ('pid' | 'ppid')[];
  readonly header: boolean;
  /** Children of this process; `undefined`: every process. */
  readonly ppid?: number;
}

/** `(-A | --ppid <pid>) -o <pid,ppid> [--no-headers]`, in any order; `null`: not this form. */
function listForm(args: readonly string[]): ListForm | null {
  let columns: ListForm['columns'] | undefined;
  let header = true;
  let all = false;
  let ppid: number | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-A' && !all) all = true;
    else if (arg === '--no-headers') header = false;
    else if (arg === '-o' && columns === undefined) {
      const names = (args[++i] ?? '').split(',');
      if (!names.every((name) => COLUMNS.has(name))) return null;
      columns = names as ('pid' | 'ppid')[];
    } else if (arg === '--ppid' && ppid === undefined) {
      const text = args[++i] ?? '';
      if (!/^[1-9]\d*$/u.test(text)) return null;
      ppid = Number(text);
    } else return null;
  }
  if (columns === undefined || all === (ppid !== undefined)) return null;
  return { columns, header, ...(ppid === undefined ? {} : { ppid }) };
}

/** What procps `ps` answers; `null`: a form this one does not have. */
export function formatProcessSnapshot(
  args: readonly string[],
  rows: readonly ProcessSnapshot[],
): ProcessListing | null {
  // procps: a pid column is as wide as the longest pid, five at least.
  const width = rows.reduce((max, { pid }) => Math.max(max, String(pid).length), 5);
  const cell = (value: string | number): string => String(value).padStart(width);
  if (args.length === 0) {
    const lines = [
      `${cell('PID')} TTY          TIME CMD`,
      ...rows.map(({ pid, command }) => `${cell(pid)} ?        00:00:00 ${command}`),
      '',
    ];
    return { stdout: lines.join('\n'), code: 0 };
  }
  const form = listForm(args);
  if (form === null) return null;
  const { columns, header, ppid } = form;
  const listed = ppid === undefined ? rows : rows.filter((row) => row.ppid === ppid);
  const lines = [
    ...(header ? [columns.map((name) => cell(name.toUpperCase()))] : []),
    ...listed.map((row) => columns.map((name) => cell(row[name]))),
  ];
  // No process found: 1, a caller's "no children" (`tree-kill`).
  return {
    stdout: lines.map((cells) => `${cells.join(' ')}\n`).join(''),
    code: listed.length === 0 ? 1 : 0,
  };
}
