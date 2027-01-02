import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';

const repo = fileURLToPath(new URL('../../../..', import.meta.url));
export const HOST = 'tests/integration/fixtures/host-pid/host.mts';
export const PUBLIC_HOST = 'tests/integration/fixtures/host-pid/public-host.mts';
export const OS_PID = './tests/integration/fixtures/host-pid/os-pid.mjs';

/** A host's lines, stderr and status. `SIGKILL`: `unshare` outlives a `SIGTERM`, and its child with it. */
export function runHost(command: string, args: string[], env: Record<string, string> = {}) {
  const run = spawnSync(command, args, {
    cwd: repo,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 45_000,
    killSignal: 'SIGKILL',
  });
  return { lines: run.stdout.trim().split('\n'), stderr: run.stderr, status: run.status };
}

const numbers = (lines: string[], pattern: RegExp) =>
  lines.flatMap((line) => {
    const match = pattern.exec(line);
    return match ? [Number(match[1])] : [];
  });

/**
 * The guest's ppid is the host's `process.pid`; `$$` is its `sh` child's pid, a server's ppid its
 * `sh`'s; the host and its other children live to the end. Returns the pids of the shells and of the
 * servers.
 */
export function expectLivingTree(lines: string[]): { shells: number[]; servers: number[] } {
  const host = lines[0]?.split(' ')[1];
  const shells = numbers(lines, /^sh (\d+) stopped$/);
  expect(lines[1]).toBe(`guest 4 ppid ${host}`);
  expect(numbers(lines, /^sh (\d+)$/)).toEqual(shells);
  expect(numbers(lines, /^server \d+ ppid (\d+)$/)).toEqual(shells);
  expect(lines.slice(-4)).toEqual([
    'guest 4 exit 0 null',
    'sibling 2 exit 7 null',
    'sibling 3 exit 7 null',
    'host exits',
  ]);
  return { shells, servers: numbers(lines, /^server (\d+) ppid \d+$/) };
}
