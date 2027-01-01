// Shell `git` of rifty on Memory VFS beside the host's git in a folder of $TMPDIR, same steps.
// From the repository root, with TMPDIR set: pnpm exec tsx docs/backlog/shell/reference/git-audit-2026-12-29-b/<id>.mts
// Host git: no global or system settings, no repository above the folder.
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { git } from '../../../../../packages/shell/src/commands/git.ts';
import { startGitServer } from '../../../../../packages/shell/tests/_git-http-server.ts';
import { syncMirror } from '../../../../../packages/vfs/src/index.ts';
import { installMemoryFs } from '../../../../../packages/vfs/src/internal/index.ts';

if (!process.env.TMPDIR) throw new Error('TMPDIR is not set');
export const WORK = mkdtempSync(join(process.env.TMPDIR, 'git-audit-b-'));
// The host's `git http-backend` inherits these.
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CEILING_DIRECTORIES: WORK,
});

const dec = new TextDecoder();
export const ID = {
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.com',
};
const HOST_EXTRA = {
  ...ID,
  GIT_CONFIG_COUNT: '2',
  GIT_CONFIG_KEY_0: 'maintenance.auto',
  GIT_CONFIG_VALUE_0: 'false',
  GIT_CONFIG_KEY_1: 'protocol.file.allow',
  GIT_CONFIG_VALUE_1: 'always',
};

export interface Run {
  status: number | string | null;
  stdout: string;
  stderr: string;
}
type Env = Record<string, string>;

/** The host's git in `cwd`; `env` is added to identity and the two settings above. */
export function host(cwd: string, home: string, args: string[], env: Env = {}): Run {
  const o = spawnSync('git', args, {
    cwd,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: home,
      LC_ALL: 'C',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CEILING_DIRECTORIES: WORK,
      GIT_PROGRESS_DELAY: '100000',
      ...HOST_EXTRA,
      ...env,
    },
  });
  return { status: o.status, stdout: o.stdout.toString(), stderr: o.stderr.toString() };
}

/** rifty's shell `git`, in process, on the installed Memory VFS. */
export async function guest(cwd: string, args: string[], env: Env = {}): Promise<Run> {
  const out: Uint8Array[] = [];
  const err: Uint8Array[] = [];
  const bytes = (s: string | Uint8Array) =>
    typeof s === 'string' ? new TextEncoder().encode(s) : s;
  const ctx = {
    cwd,
    env: { ...ID, ...env },
    stdout: { write: (s: string | Uint8Array) => void out.push(bytes(s)) },
    stderr: { write: (s: string | Uint8Array) => void err.push(bytes(s)) },
  };
  let status: Run['status'];
  try {
    status = await git(args, ctx);
  } catch (e) {
    status = `THROW ${e instanceof Error ? e.stack : String(e)}`;
  }
  return {
    status,
    stdout: Buffer.concat(out).toString(),
    stderr: Buffer.concat(err).toString(),
  };
}

/** `r` on the host (in WORK) and `/r` in rifty, both `git init -b main`. */
export async function pair(name: string) {
  installMemoryFs();
  const home = mkdtempSync(join(WORK, `${name}-`));
  const cwd = join(home, 'r');
  mkdirSync(cwd);
  const disk = syncMirror();
  disk.mkdirSync('/r', {});
  const oracle = (args: string[], env?: Env) => host(cwd, home, args, env);
  const rifty = (args: string[], env?: Env) => guest('/r', args, env);
  const both = async (args: string[]) => {
    const g = oracle(args);
    const x = await rifty(args);
    if (g.status !== 0 || x.status !== 0) console.log('SETUP FAIL', args.join(' '), g, x);
    return { git: g, rifty: x };
  };
  const write = (n: string, content: string | Uint8Array) => {
    mkdirSync(dirname(join(cwd, n)), { recursive: true });
    writeFileSync(join(cwd, n), content);
    disk.mkdirSync(dirname(`/r/${n}`), { recursive: true });
    disk.writeFileSync(
      `/r/${n}`,
      typeof content === 'string' ? new TextEncoder().encode(content) : content,
    );
  };
  const remove = (n: string) => {
    rmSync(join(cwd, n), { recursive: true });
    disk.rmSync(`/r/${n}`, { recursive: true });
  };
  const link = (target: string, n: string) => {
    symlinkSync(target, join(cwd, n));
    disk.symlinkSync(target, `/r/${n}`);
  };
  /** Worktree of rifty: path → content, `-> target` or `<dir>` (`dir/`). */
  const files = () => {
    const all: Record<string, string> = {};
    const walk = (at: string): void => {
      for (const { name: n, isDirectory, isSymbolicLink } of disk.readdirSync(`/r${at}`)) {
        const p = `${at}/${n}`;
        if (p === '/.git') continue;
        if (isSymbolicLink) all[p.slice(1)] = `-> ${disk.readlinkSync(`/r${p}`)}`;
        else if (isDirectory) {
          all[`${p.slice(1)}/`] = '<dir>';
          walk(p);
        } else all[p.slice(1)] = dec.decode(disk.readFileBytesSync(`/r${p}`));
      }
    };
    walk('');
    return all;
  };
  /** Worktree of the host, same shape. */
  const hostFiles = () => {
    const all: Record<string, string> = {};
    const walk = (at: string): void => {
      for (const e of readdirSync(join(cwd, at), { withFileTypes: true })) {
        const p = join(at, e.name);
        if (p === '.git') continue;
        if (e.isSymbolicLink()) all[p] = `-> ${readlinkSync(join(cwd, p))}`;
        else if (e.isDirectory()) {
          all[`${p}/`] = '<dir>';
          walk(p);
        } else all[p] = readFileSync(join(cwd, p), 'utf8');
      }
    };
    walk('');
    return all;
  };
  /** rifty's `/r` becomes a copy of the host's `r`, `.git` included. */
  const takeOver = () => {
    disk.rmSync('/r', { recursive: true });
    const walk = (at: string): void => {
      disk.mkdirSync(`/r${at}`, {});
      for (const e of readdirSync(join(cwd, at), { withFileTypes: true })) {
        const p = `${at}/${e.name}`;
        if (e.isDirectory()) walk(p);
        else if (e.isSymbolicLink()) disk.symlinkSync(readlinkSync(join(cwd, p)), `/r${p}`);
        else disk.writeFileSync(`/r${p}`, readFileSync(join(cwd, p)));
      }
    };
    walk('');
  };
  await both(['init', '-q', '-b', 'main']);
  return { home, cwd, disk, oracle, rifty, both, write, remove, link, files, hostFiles, takeOver };
}

/** Host repository `up` served by the host's `git http-backend`; rifty on a fresh Memory VFS. */
export async function served(name: string) {
  const home = mkdtempSync(join(WORK, `${name}-`));
  let clock = 1_700_000_000;
  const hostIn = (dir: string, args: string[]) => {
    const d = `${++clock} +0000`;
    return host(join(home, dir), home, args, { GIT_AUTHOR_DATE: d, GIT_COMMITTER_DATE: d });
  };
  hostIn('.', ['init', '-q', '-b', 'main', 'up']);
  const { server, port } = await startGitServer(home);
  installMemoryFs();
  const disk = syncMirror();
  const rifty = (cwd: string, args: string[], env: Env = {}) => guest(cwd, args, env);
  const read = (p: string) => {
    try {
      return dec.decode(disk.readFileBytesSync(p));
    } catch (e) {
      return `<${(e as { code?: string }).code ?? String(e)}>`;
    }
  };
  const close = () => new Promise<void>((done) => server.close(() => done()));
  return { home, hostIn, rifty, disk, read, url: `http://localhost:${port}/up/.git`, close };
}

export const J = JSON.stringify;
// Product code = main at the merge base (this branch changes docs only).
const base = spawnSync('git', ['merge-base', 'HEAD', 'origin/main']).stdout.toString().slice(0, 10);
const version = host(WORK, WORK, ['--version']).stdout.trim();
console.log(`# ${version}, Node ${process.version}, main ${base}`);
