/**
 * `git apply` of random patches written by the host's git, some with the lines of `diff -u` alone, then
 * cut short at a random byte, with bytes put wrong, blank lines (LF, CRLF), a `diff --git` line put in, or
 * several of these, beside git, at the root or in `d`: the same exit code and files to the byte. Or rifty refuses
 * (`git.apply.*`, status 128) and leaves every file as it was. `PATCHES=4000` for a long run,
 * `FIRST=<seed>` to repeat one.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import { pair } from './_git-pair.ts';

afterEach(() => resetSyncMirror());

const FIRST = Number(process.env.FIRST ?? 0);
const PATCHES = Number(process.env.PATCHES ?? 150);
const PATHS = ['a', 'b', 'c', 'd/e', 'd/f', 'n'] as const;
const WORDS = ['one', 'two', 'three', '', 'x', '  y', 'a b', 'end'];
const BYTES = ['\n', '\r', ' ', '-', '+', '@', '\\', 'x', '0', '9', '/', ','];

function random(seed: number): () => number {
  let state = Math.imul(seed + 1, 0x9e3779b1) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

type Tree = Partial<Record<(typeof PATHS)[number], string>>;

/** `git diff --cached` from `before` to `after`, in a repository of its own. */
function diffOf(before: Tree, after: Tree, exec: readonly string[], ...how: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-apply-diff-'));
  const run = (...args: string[]) =>
    spawnSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        LC_ALL: 'C',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CEILING_DIRECTORIES: dirname(dir),
      },
    }).stdout;
  const put = (tree: Tree, runs: readonly string[] = []) => {
    for (const path of PATHS) rmSync(join(dir, path), { force: true });
    for (const [path, text] of Object.entries(tree)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
      chmodSync(join(dir, path), runs.includes(path) ? 0o755 : 0o644);
    }
    run('add', '-A');
  };
  run('init', '-q');
  put(before);
  run('-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-qm', 'before');
  put(after, exec);
  const patch = run(...how);
  rmSync(dir, { recursive: true });
  return patch;
}

it(`${PATCHES} random broken patches apply as git applies them`, async () => {
  const differ: string[] = [];
  const outcomes: Record<string, number> = {};
  const count = (outcome: string) => {
    outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
  };
  for (let seed = FIRST; seed < FIRST + PATCHES; seed++) {
    const next = random(seed);
    const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)] as T;
    const text = () => {
      const end = next() < 0.15 ? '\r\n' : '\n';
      const lines = Array.from({ length: 1 + Math.floor(next() * 9) }, () => pick(WORDS));
      return lines.join(end) + (next() < 0.03 ? '' : end);
    };
    const before: Tree = {};
    for (const path of PATHS) if (path !== 'n' && next() < 0.8) before[path] = text();
    const after: Tree = { ...before };
    for (const path of PATHS) {
      const kind = pick(['keep', 'edit', 'edit', 'edit', 'delete', 'add']);
      const old = before[path];
      if (kind === 'delete') delete after[path];
      else if (kind === 'add' && old === undefined) after[path] = text();
      else if (kind === 'edit' && old !== undefined) {
        // Of the lines before the last LF.
        const lines = old.split('\n');
        const at = Math.floor(next() * Math.max(1, lines.length - 1));
        const gone = Math.min(pick([0, 1, 1, 2]), lines.length - 1 - at);
        lines.splice(at, gone, ...(next() < 0.7 ? [pick(WORDS)] : []));
        after[path] = lines.join('\n');
      }
    }
    const exec = PATHS.filter(() => next() < 0.1);
    const config = pick([[], ['-c', 'diff.suppressBlankEmpty=true']]);
    const renames = pick(['-M', '--no-renames']);
    let patch = diffOf(
      before,
      after,
      exec,
      ...config,
      'diff',
      '--cached',
      `-U${pick([1, 3, 3])}`,
      renames,
    );
    if (patch === '') continue;
    const how = pick(['cut', 'bytes', 'both', 'blank', 'blank, cut', 'blank, cut', 'whole']);
    if (next() < 0.3) patch = patch.replace(/^(diff --git|index|new file|deleted file) .*\n/gm, '');
    if (patch === '') continue;
    if (next() < 0.2) patch = patch.replaceAll('\n', '\r\n');
    if (how.startsWith('blank'))
      for (let n = 1 + Math.floor(next() * 3); n > 0; n--) {
        const starts = [0, ...[...patch.matchAll(/\n/g)].map(({ index }) => index + 1)];
        const at = pick(starts);
        patch =
          patch.slice(0, at) +
          pick(['\n', '\n', '\r\n', '\r\n', 'diff --git a/b b/b\n']) +
          patch.slice(at);
      }
    if (how.endsWith('cut') || how === 'both')
      patch = patch.slice(0, 1 + Math.floor(next() * (patch.length - 1)));
    if (how === 'bytes' || how === 'both')
      for (let n = 1 + Math.floor(next() * 3); n > 0 && patch !== ''; n--) {
        const at = Math.floor(next() * patch.length);
        // rifty reads no mode in an `index` line (backlog `shell/git-apply-index-mode`).
        if (patch.slice(patch.lastIndexOf('\n', at - 1) + 1).startsWith('index ')) continue;
        patch = patch.slice(0, at) + pick(BYTES) + patch.slice(at + 1);
      }

    const repo = await pair();
    for (const path of ['a', 'b', 'c', 'd/e']) repo.remove(path);
    for (const [path, content] of Object.entries(before)) repo.write(path, content);
    writeFileSync(join(repo.cwd, '../p'), patch);
    repo.disk.writeFileSync('/p', new TextEncoder().encode(patch));
    const cwd = next() < 0.3 ? 'd' : '';
    repo.mkdir('d');
    const was = repo.files();
    const mine = await repo
      .rifty('-C', join('/r', cwd), 'apply', '/p')
      .catch((error: unknown) => ({ status: String(error), stderr: '' }));
    const real = repo.oracle('-C', join(repo.cwd, cwd), 'apply', join(repo.cwd, '../p'));
    const [files, hostFiles] = [repo.files(), repo.hostFiles()];
    const reason = /^Not implemented: (git\.apply\.\S+)\n$/.exec(mine.stderr)?.[1];
    const same = mine.status === real.status && JSON.stringify(files) === JSON.stringify(hostFiles);
    if (
      reason !== undefined &&
      mine.status === 128 &&
      JSON.stringify(files) === JSON.stringify(was)
    )
      count(real.status === 0 ? `applied by git, refused: ${reason}` : 'refused by both');
    // An assertion of git 2.53 (`check_preimage`) stops it on some patches it was to apply.
    else if (
      real.status === null &&
      mine.status !== 0 &&
      JSON.stringify(files) === JSON.stringify(was)
    )
      count('git aborted');
    else if (same) count(mine.status === 0 ? 'applied as by git' : 'refused by both');
    else {
      const touched = JSON.stringify(files) === JSON.stringify(was) ? '' : ', files changed';
      console.log(`seed ${seed} ${how}: rifty ${mine.status}${touched}, git ${real.status}`);
      differ.push(
        JSON.stringify(
          { seed, how, patch, mine: { ...mine, files }, git: { ...real, files: hostFiles } },
          null,
          1,
        ),
      );
    }
    resetSyncMirror();
  }
  console.log(outcomes);
  expect(differ.slice(0, 3).join('\n'), `${differ.length} of ${PATCHES} differ`).toBe('');
}, 600_000);
