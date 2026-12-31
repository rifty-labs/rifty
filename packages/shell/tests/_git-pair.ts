/** A repository in rifty beside one of the host's git. */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { expect, onTestFinished } from 'vitest';
import { git } from '../src/commands/git.ts';
import { makeCtx } from './_ctx.ts';

/** One repository in rifty and one of the host's git: the same files, the same commands. */
export async function pair() {
  installMemoryFs();
  const home = mkdtempSync(join(tmpdir(), 'rifty-work-kept-'));
  onTestFinished(() => rmSync(home, { recursive: true }));
  const cwd = join(home, 'r');
  mkdirSync(cwd);
  const disk = syncMirror();
  disk.mkdirSync('/r', {});
  const env = {
    GIT_AUTHOR_NAME: 'T',
    GIT_AUTHOR_EMAIL: 't@example.com',
    GIT_COMMITTER_NAME: 'T',
    GIT_COMMITTER_EMAIL: 't@example.com',
  };
  const oracle = (...args: string[]) => ask(args);
  /** Commits for the host's git alone, as `git fast-import` reads them. */
  const feed = (stream: string) =>
    expect(ask(['fast-import', '--quiet'], stream)).toMatchObject({ status: 0 });
  const ask = (args: string[], input?: string) => {
    const { status, stdout, stderr } = spawnSync('git', args, {
      cwd,
      input,
      encoding: 'utf8',
      env: {
        ...env,
        PATH: process.env.PATH,
        HOME: home,
        LC_ALL: 'C',
        GIT_CONFIG_NOSYSTEM: '1',
        // After 2 s of work (a loaded machine) `reset --hard` tells "Updating files" on stderr.
        GIT_PROGRESS_DELAY: '100000',
      },
    });
    return { status, stdout, stderr };
  };
  const rifty = async (...args: string[]) => {
    const { ctx, out, err } = makeCtx({ cwd: '/r', env });
    return { status: await git(args, ctx), stdout: out(), stderr: err() };
  };
  const both = async (...args: string[]) => {
    expect(oracle(...args), args.join(' ')).toMatchObject({ status: 0 });
    expect(await rifty(...args), args.join(' ')).toMatchObject({ status: 0 });
  };
  const write = (name: string, content: string) => {
    mkdirSync(dirname(join(cwd, name)), { recursive: true });
    writeFileSync(join(cwd, name), content);
    disk.mkdirSync(dirname(`/r/${name}`), { recursive: true });
    disk.writeFileSync(`/r/${name}`, new TextEncoder().encode(content));
  };
  const remove = (name: string) => {
    rmSync(join(cwd, name), { recursive: true });
    disk.rmSync(`/r/${name}`, { recursive: true });
  };
  /** Every file: the disk as somebody left it. */
  const files = (): Record<string, string> => {
    const all: Record<string, string> = {};
    const walk = (at: string): void => {
      for (const { name, isDirectory, isSymbolicLink } of disk.readdirSync(`/r${at}`)) {
        const path = `${at}/${name}`;
        if (path === '/.git') continue;
        if (isSymbolicLink) all[path.slice(1)] = `-> ${disk.readlinkSync(`/r${path}`)}`;
        else if (isDirectory) walk(path);
        else all[path.slice(1)] = new TextDecoder().decode(disk.readFileBytesSync(`/r${path}`));
      }
    };
    walk('');
    return all;
  };
  const hostFiles = (): Record<string, string> => {
    const all: Record<string, string> = {};
    const walk = (at: string): void => {
      for (const entry of readdirSync(join(cwd, at), { withFileTypes: true })) {
        const path = join(at, entry.name);
        if (path === '.git') continue;
        if (entry.isSymbolicLink()) all[path] = `-> ${readlinkSync(join(cwd, path))}`;
        else if (entry.isDirectory()) walk(path);
        else all[path] = readFileSync(join(cwd, path), 'utf8');
      }
    };
    walk('');
    return all;
  };
  const link = (target: string, name: string) => {
    symlinkSync(target, join(cwd, name));
    disk.symlinkSync(target, `/r/${name}`);
  };
  const chmod = (name: string, mode: number) => {
    chmodSync(join(cwd, name), mode);
    disk.chmodSync(`/r/${name}`, mode);
  };
  const mkdir = (name: string) => {
    mkdirSync(join(cwd, name), { recursive: true });
    disk.mkdirSync(`/r/${name}`, { recursive: true });
  };
  /** rifty's repository becomes a copy of the host's, whatever git made of it. */
  const takeOver = () => {
    disk.rmSync('/r', { recursive: true });
    const walk = (at: string): void => {
      disk.mkdirSync(`/r${at}`, {});
      for (const entry of readdirSync(join(cwd, at), { withFileTypes: true })) {
        const path = `${at}/${entry.name}`;
        if (entry.isDirectory()) walk(path);
        else if (entry.isSymbolicLink())
          disk.symlinkSync(readlinkSync(join(cwd, path)), `/r${path}`);
        else disk.writeFileSync(`/r${path}`, readFileSync(join(cwd, path)));
      }
    };
    walk('');
  };
  /** Files, index and HEAD, to the byte. */
  const state = () => ({
    files: files(),
    index: disk.readFileBytesSync('/r/.git/index'),
    HEAD: disk.readFileBytesSync('/r/.git/HEAD'),
    main: disk.readFileBytesSync('/r/.git/refs/heads/main'),
    gitdir: disk.readdirSync('/r/.git'),
  });
  /** The host's git on the repository rifty wrote, once found sound. */
  const reread = (...args: string[]) => {
    const copy = join(home, 'reread');
    const walk = (at: string): void => {
      mkdirSync(`${copy}${at}`);
      for (const { name, isDirectory } of disk.readdirSync(`/r/.git${at}`)) {
        if (isDirectory) walk(`${at}/${name}`);
        else writeFileSync(`${copy}${at}/${name}`, disk.readFileBytesSync(`/r/.git${at}/${name}`));
      }
    };
    walk('');
    const sound = oracle('--git-dir', copy, 'fsck', '--full', '--no-progress', '--no-dangling');
    expect(sound).toEqual({ status: 0, stdout: '', stderr: '' });
    const answer = oracle('--git-dir', copy, ...args);
    rmSync(copy, { recursive: true });
    return answer;
  };
  await both('init', '-b', 'main');
  // It goes on in the background, among the files read here.
  oracle('config', 'maintenance.auto', 'false');
  for (const name of ['a', 'b', 'c', 'd/e']) write(name, `${name} base\n`);
  await both('add', '.');
  await both('commit', '-m', 'base');
  return {
    cwd,
    disk,
    oracle,
    feed,
    rifty,
    both,
    write,
    remove,
    link,
    chmod,
    mkdir,
    files,
    hostFiles,
    state,
    reread,
    takeOver,
    env,
  };
}

export type Repo = Awaited<ReturnType<typeof pair>>;

/** The guest's index, read by the host's git. */
export function indexOf({ cwd, disk }: Repo, ...how: string[]): string {
  const copy = join(cwd, '.git/guest-index');
  writeFileSync(copy, disk.readFileBytesSync('/r/.git/index'));
  const env = { PATH: process.env.PATH, GIT_INDEX_FILE: copy };
  return spawnSync('git', ['ls-files', '-s', ...how], { cwd, encoding: 'utf8', env }).stdout;
}
