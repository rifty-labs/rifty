/** One repository twice: the host's git on disk and rifty's `git` in memory, command by command. */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { expect, onTestFinished } from 'vitest';
import { git } from '../src/commands/git.ts';
import { makeCtx } from './_ctx.ts';

// Git 2.56's cmd_stash reserves status 1 for merge conflicts. The shell follows Git 2.43.
const version = execFileSync('git', ['--version'], { encoding: 'utf8' });
const [, major, minor] = /^git version (\d+)\.(\d+)/.exec(version) ?? [];
const nativeRefusal = Number(major) > 2 || (major === '2' && Number(minor) >= 56) ? 128 : 1;

export async function pair() {
  installMemoryFs();
  const home = mkdtempSync(join(tmpdir(), 'rifty-stash-cli-'));
  onTestFinished(() => rmSync(home, { recursive: true }));
  // Else git goes on in the background after a commit, while the files are read or removed.
  writeFileSync(join(home, '.gitconfig'), '[maintenance]\n\tauto = false\n[gc]\n\tauto = 0\n');
  const cwd = join(home, 'r');
  mkdirSync(cwd);
  const disk = syncMirror();
  disk.mkdirSync('/r', {});
  const write = (path: string, text: string | Uint8Array) => {
    disk.writeFileSync(`/r/${path}`, Buffer.from(text as string));
    writeFileSync(join(cwd, path), text);
  };
  const config = (text: string | Uint8Array) => write('.git/config', text);
  const oracle = (...args: string[]) =>
    spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=t@example.com', ...args], {
      cwd,
      encoding: 'utf8',
      env: { HOME: home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' },
    });
  const compare = async (expected: 0 | 1 | 2 | 3 | 5 | 128, ...args: string[]) => {
    const result = makeCtx({ cwd: '/r' });
    const status = await git(args, result.ctx);
    const native = oracle(...args);
    expect(native.status, args.join(' ')).toBe(
      expected === 1 && args[0] === 'stash' ? nativeRefusal : expected,
    );
    expect({ status, stderr: result.err() }, args.join(' ')).toEqual({
      status: expected,
      stderr: native.stderr,
    });
    if (args[0] === 'config' || args[0] === 'remote') {
      expect(result.out(), args.join(' ')).toBe(native.stdout);
    }
    if (args[1] === 'pop' && native.stdout.includes('The stash entry is kept')) {
      expect(result.out()).toContain(native.stdout.trimEnd().split('\n').at(-1));
    }
    return result.out();
  };
  const run = (...args: string[]) => compare(0, ...args);
  const refuse = (code: 1 | 128, ...args: string[]) => compare(code, 'stash', ...args);
  await run('init', '-b', 'main');
  const seed = async () => {
    write('first', 'one');
    write('last', 'two');
    await run('add', '.');
    await run('commit', '-m', 'base');
  };
  return { write, config, run, compare, refuse, seed, disk, cwd, oracle };
}
