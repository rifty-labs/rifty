/**
 * The real tools' answer to the rows of one part (`child`, `npm`, `hook`) of `cases.mts`:
 * `node real.mts <out.json> <part>`. Each tree in a fresh directory under `$TMPDIR`, printed back as
 * `/work`. Versions: whatever this machine has — `capture.sh` runs it where they are pinned.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type Row, rows } from './cases.mts';

interface Answer {
  status?: number | null;
  stdout?: string;
  stderr?: string;
  error?: string;
}

const NODE = dirname(process.execPath);
const part = process.argv[3];
const partOf = (r: Row) =>
  r.via === 'hook' ? 'hook' : r.via === 'npm run' || r.via === 'npx' ? 'npm' : 'child';
const mine = [...rows()].filter((r) => partOf(r) === part);
if (mine.length === 0) throw new Error('usage: real.mts <out.json> child|npm|hook');

const dirs = new Map<object, string>();
function lay(r: Row): string {
  const known = dirs.get(r.tree);
  if (known) return known;
  const dir = mkdtempSync(join(tmpdir(), 'path-search-'));
  dirs.set(r.tree, dir);
  for (const [file, entry] of Object.entries(r.tree)) {
    const path = join(dir, file);
    mkdirSync(dirname(path), { recursive: true });
    if ('link' in entry) symlinkSync(entry.link.replaceAll('/work', dir), path);
    else {
      writeFileSync(path, entry[0].replaceAll('/work', dir));
      chmodSync(path, entry[1]);
    }
  }
  return dir;
}

const out: Record<string, Answer> = {};
async function one(r: Row): Promise<void> {
  const dir = lay(r);
  const here = (s: string) => s.replaceAll('/work', dir).replaceAll('@NODE@', NODE);
  const back = (s: string) => s.replaceAll(dir, '/work').replaceAll(NODE, '@NODE@');
  if (r.via === 'hook') {
    const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
    const git = (...args: string[]) =>
      spawnSync(
        'git',
        ['-c', 'user.name=u', '-c', 'user.email=u@x', '-c', 'core.hooksPath=hooks', ...args],
        {
          cwd: dir,
          env,
          encoding: 'utf8',
        },
      );
    git('init', '-q');
    const commit = git('commit', '-q', '--allow-empty', '-m', 'x');
    out[r.key] = {
      status: commit.status,
      stdout: back(commit.stdout),
      stderr: back(commit.stderr),
    };
    return;
  }
  const env = Object.fromEntries(Object.entries(r.env).map(([key, value]) => [key, here(value)]));
  await new Promise<void>((done) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(here(r.argv[0]!), r.argv.slice(1).map(here), {
        cwd: here(r.cwd),
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      // A start libuv refuses at once (ELOOP) is thrown, not emitted.
      out[r.key] = { error: (error as NodeJS.ErrnoException).code };
      return done();
    }
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error: NodeJS.ErrnoException) => {
      out[r.key] = { error: error.code };
      done();
    });
    child.on('close', (code) => {
      out[r.key] ??= { status: code, stdout: back(stdout), stderr: back(stderr) };
      done();
    });
  });
}

const queue = [...mine];
await Promise.all(
  [1, 2, 3, 4].map(async () => {
    for (let r = queue.shift(); r; r = queue.shift()) await one(r);
  }),
);
writeFileSync(
  process.argv[2]!,
  JSON.stringify(Object.fromEntries(mine.map((r) => [r.key, out[r.key]]))),
);
for (const dir of dirs.values()) rmSync(dir, { recursive: true, force: true });
console.log(part, mine.length);
