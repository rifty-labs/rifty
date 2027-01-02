/**
 * A line three ways, typed at the terminal, `bash -c`, a bash file, against bash 5.3.9 recorded in
 * `fixtures/<fixture>/linux.json` (live where the host's bash is that version: `_gnu-recorded.ts`).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect } from 'vitest';
import { Shell } from '../src/index.ts';
import { gnuRecorded } from './_gnu-recorded.ts';

export interface Row {
  readonly stdout: string;
  readonly stderr: string;
  readonly status: number | null;
}
export type Mode = 'line' | 'bash' | 'file';
export const MODES: readonly Mode[] = ['line', 'bash', 'file'];
export const ENV = { PATH: '/usr/bin:/bin', HOME: '/home/web', LC_ALL: 'C' };
export const UTF8 = { LC_ALL: 'C.UTF-8' };

/** bash's answer to `line` run as `bash -c` or as the file `s.sh`, in a directory holding `file`. */
function bash(line: string, mode: Mode, env: Record<string, string>): Row {
  const cwd = mkdtempSync(join(tmpdir(), 'bash-three-ways-'));
  try {
    writeFileSync(join(cwd, 'file'), '');
    if (mode === 'file') writeFileSync(join(cwd, 's.sh'), line);
    const args = mode === 'file' ? ['s.sh'] : ['-c', line];
    const r = spawnSync('bash', args, {
      argv0: 'bash',
      cwd,
      env: { ...ENV, ...env },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { stdout: r.stdout, stderr: r.stderr, status: r.status };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

const context = (mode: Mode, env: Record<string, string>): string =>
  [mode === 'file' ? 'file' : '', ...Object.entries(env).map(([k, v]) => `${k}=${v}`)]
    .filter(Boolean)
    .join(' ');
/** bash's recorded answers: `answer(line, mode)`; `named` says which bash. */
export function recordedBash(fixture: string) {
  const reference = gnuRecorded<Row>(fixture);
  const answer = (line: string, mode: Mode, env: Record<string, string> = {}): Row =>
    reference.row(line, () => bash(line, mode === 'line' ? 'bash' : mode, env), context(mode, env));
  return { answer, named: reference.named };
}

export type Thrown = {
  readonly name: string;
  readonly feature?: string;
  readonly message?: string;
};
export type Rifty = Row | { readonly thrown: Thrown };
export async function rifty(
  line: string,
  mode: Mode,
  env: Record<string, string> = {},
  fileSystem = new MemoryFsSync(),
): Promise<Rifty> {
  fileSystem.loadFixture({ '/work/file': '', ...(mode === 'file' ? { '/work/s.sh': line } : {}) });
  const sh = new Shell({ cwd: '/work', fileSystem, env: { ...ENV, ...env } });
  const typed =
    mode === 'line'
      ? line
      : mode === 'file'
        ? 'bash s.sh'
        : `bash -c '${line.replaceAll("'", "'\\''")}'`;
  try {
    const { stdout, stderr, exitCode } = await sh.run(typed);
    return { stdout, stderr, status: exitCode };
  } catch (error) {
    const { name, feature, message } = error as Thrown;
    return { thrown: { name, feature, message } };
  }
}

/** As bash: the same answer; at the terminal a syntax error is thrown, in bash's words. */
export function same(got: Rifty, bash: Row, mode: Mode): void {
  if (!('thrown' in got)) return void expect(plain(got, mode)).toEqual(plain(bash, mode));
  expect([mode, got.thrown.name, bash.status]).toEqual(['line', 'SyntaxError', 2]);
  expect(bash.stderr).toContain(got.thrown.message!.replace(/^shell: /u, ''));
}

/** A terminal names no line: `bash: x` for `bash -c`'s `bash: line 1: x` (fixture's plainStderr). */
export const plain = (row: Row, mode: Mode): Row =>
  mode === 'line'
    ? { ...row, stderr: row.stderr.replace(/^bash: (?:-c: )?(?:line \d+: )?/gmu, '') }
    : row;
