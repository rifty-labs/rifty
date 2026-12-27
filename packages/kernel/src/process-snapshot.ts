/** The table's rows on the wire and, by the first `ps`, as it prints them (`_process-listing.ts`). */

import type { ProcessListing } from './_process-listing.ts';
import { positivePid, rpcRecord } from './process-control-frame.ts';
import type { ProcessSnapshot } from './process-handle.ts';

export function rpcString(value: unknown, owner: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError(`${owner} must be a non-empty string`);
  }
  return value;
}

/** What `pgrep -f` (procps 4.0.4) reads of a command line; it crosses the ring, of 1 MiB, with the others. */
const LINE_LIMIT = 131_072;
let titleOf = (line: string): string => line;
/** What each list of processes shows of a command line: a program may name its process itself. */
export const setProcessTitle = (title: typeof titleOf): void => {
  titleOf = title;
};
export const tableLine = (command: string): string => titleOf(command).slice(0, LINE_LIMIT);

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

/** What procps `ps` answers of the `rows` once it is loaded; `null`: a form this one does not have. */
export async function formatProcessSnapshot(
  args: readonly string[],
  rows: () => readonly ProcessSnapshot[],
): Promise<ProcessListing | null> {
  const { listing } = await import('./_process-listing.ts');
  return listing(args, rows());
}
