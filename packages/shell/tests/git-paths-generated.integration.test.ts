/**
 * Random edits and commands that take paths, beside the host's git: after each command the same exit
 * code, files and index. `SEQUENCES=1400` for a long run, `FIRST=<seed>` to repeat one.
 */
import { rmSync } from 'node:fs';
import { resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import { type Repo, indexOf, pair } from './_git-pair.ts';

afterEach(() => resetSyncMirror());

const FIRST = Number(process.env.FIRST ?? 0);
const SEQUENCES = Number(process.env.SEQUENCES ?? 60);
const PATHS = ['a', 'b', 'c', 'd', 'd/e', 'd/x', 'd/x/y', 'n'] as const;

function random(seed: number): () => number {
  let state = Math.imul(seed + 1, 0x9e3779b1) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

const isAt = (files: Record<string, string>, path: string): boolean =>
  Object.keys(files).some((name) => name === path || name.startsWith(`${path}/`));

/** One edit of the disk, or `undefined` where it cannot be made. */
function edit(repo: Repo, path: string, pick: <T>(from: readonly T[]) => T): string | undefined {
  const files = repo.hostFiles();
  const parents = path.split('/').slice(0, -1);
  if (parents.some((_, i) => files[parents.slice(0, i + 1).join('/')] !== undefined)) return;
  const kind = pick(['write', 'write', 'remove', 'file', 'directory', 'link', 'link']);
  if (kind === 'write') {
    // A directory, empty too, and a link stay.
    if (
      files[path] === undefined
        ? repo.disk.existsSync(`/r/${path}`)
        : files[path]?.startsWith('-> ')
    )
      return;
    repo.write(path, pick(['one\n', 'two\n', `${path} base\n`]));
    return `write ${path}`;
  }
  if (!isAt(files, path)) return;
  repo.remove(path);
  if (kind === 'file') repo.write(path, 'instead\n');
  if (kind === 'directory') repo.write(`${path}/in`, 'inside\n');
  if (kind === 'link') {
    const to = pick(['a', 'b', 'd', 'nowhere'].filter((name) => name !== path.split('/')[0]));
    repo.link(path.includes('/') ? `../${to}` : to, path);
    return `link ${path} -> ${to}`;
  }
  return `${kind} ${path}`;
}

const commands = (path: string, other: string): string[] => [
  'add -A',
  'commit -m next',
  `rm ${path}`,
  `rm -r ${path}`,
  `rm -r -f ${path} ${other}`,
  `rm --cached ${path}`,
  'reset',
  `reset -- ${path}`,
  `reset ${path} ${other}`,
  'reset --hard',
  'reset --hard HEAD~1',
  `restore ${path}`,
  'restore .',
  `restore --staged ${path}`,
  'restore --staged .',
  `restore --staged --worktree ${path}`,
  'restore --staged --worktree .',
  `restore --source HEAD~1 ${path}`,
  'restore --source HEAD~1 .',
  `restore --source HEAD ${path} ${other}`,
  `checkout -- ${path}`,
  'checkout -- .',
  `checkout HEAD -- ${path}`,
  `checkout HEAD~1 -- ${path}`,
  'checkout HEAD -- .',
];

it(`${SEQUENCES} random sequences end as git ends them`, async () => {
  const differ: string[] = [];
  for (let seed = FIRST; seed < FIRST + SEQUENCES; seed++) {
    const next = random(seed);
    const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)] as T;
    const repo = await pair();
    repo.write('a', 'second\n');
    repo.write('d/x', 'second\n');
    repo.remove('b');
    repo.link('a', 'n');
    await repo.both('add', '-A');
    await repo.both('commit', '-m', 'second');
    const steps: string[] = [];
    const outcome = async (command: string) => {
      const args = command.split(' ');
      const real = repo.oracle(...args);
      const mine = await repo.rifty(...args).catch((error) => ({ status: String(error) }));
      return [
        { status: mine.status, files: repo.files(), index: indexOf(repo) },
        {
          status: real.status,
          files: repo.hostFiles(),
          index: repo.oracle('ls-files', '-s').stdout,
        },
      ];
    };
    for (let step = 0; step < 14; step++) {
      const path = pick(PATHS);
      if (next() < 0.5) {
        steps.push(edit(repo, path, pick) ?? '');
        continue;
      }
      const command = pick(commands(path, pick(PATHS)));
      steps.push(`git ${command}`);
      const [mine, real] = await outcome(command);
      if (JSON.stringify(mine) === JSON.stringify(real)) continue;
      differ.push(JSON.stringify({ seed, steps: steps.filter(Boolean), mine, real }, null, 1));
      break;
    }
    resetSyncMirror();
    rmSync(repo.cwd, { recursive: true });
  }
  expect(differ.slice(0, 3).join('\n'), `${differ.length} of ${SEQUENCES} differ`).toBe('');
}, 600_000);
