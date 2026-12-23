import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const path = fileURLToPath(new URL('./guest-globals/main.cjs', import.meta.url));
export const guestGlobalsProgram = readFileSync(path, 'utf8');

const KEPT = ['DOMMatrix', 'ImageData', 'Path2D', 'close'];

/** Live Node's output with rifty's declared differences (ADR-0634, compat `process.md`). */
export function guestGlobalsExpected(host: 'coi' | 'no-coi'): string {
  // No isolation, no shared memory and no worker threads.
  const lacks = host === 'coi' ? ['Navigator'] : ['Navigator', 'SharedArrayBuffer'];
  const args = host === 'coi' ? [] : ['no-thread'];
  const declared = (line: string) =>
    [...line.split(' ').filter((name) => !lacks.includes(name)), ...KEPT].sort().join(' ');
  return execFileSync(process.execPath, [path, ...args], { encoding: 'utf8' })
    .split('\n')
    .map((line) => (line.startsWith('AbortController ') ? declared(line) : line))
    .join('\n');
}
