/**
 * `git branch` while the storage fails: each form, each call on `.git`, once or from then on. No
 * commit loses its name unseen, and the command does not lie about what it did. Atomicity past
 * git's own is not asked for.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { VfsError, syncMirror } from '@riftydev/vfs';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { beforeAll, expect, it, vi } from 'vitest';
import { Shell } from '../src/index.ts';
import { ENV, Repo, base, load } from './_host-git.ts';

const commit = (r: Repo, message: string) =>
  r.write('f', message).git('add', 'f').git('commit', '-qm', message);

beforeAll(() => {
  mkdirSync(base);
  const r = new Repo(base).git('init', '-q', '-b', 'main');
  commit(r, 'one');
  for (const name of ['old', 'moved', 'p/q']) r.git('branch', name);
  r.git('update-ref', 'refs/remotes/origin/far', 'old').git('pack-refs', '--all');
  for (const name of ['side', 'lone', 'moved', 'p/q']) {
    r.git('checkout', '-q', ...(name === 'side' || name === 'lone' ? ['-b', name] : [name]));
    commit(r, name).git('checkout', '-q', 'main');
  }
  commit(r, 'two')
    .git('branch', 'merged')
    .git('config', 'remote.origin.url', 'x')
    .git('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
  for (const name of ['side', 'main', 'moved', 'merged']) {
    r.git('config', `branch.${name}.description`, name);
  }
});

const OPS = [
  'readFileBytesSync',
  'readdirSync',
  'lstatSync',
  'statSync',
  'writeFileSync',
  'rmSync',
  'mkdirSync',
] as const;
const text = (path: string) => new TextDecoder().decode(syncMirror().readFileBytesSync(path));

/** Every ref by its full name, a loose one before a packed one. */
function refs(): Map<string, string> {
  const fs = syncMirror();
  const found = new Map<string, string>();
  for (const line of text('/r/.git/packed-refs').split('\n')) {
    const [oid, ref] = line.split(' ');
    if (ref?.startsWith('refs/')) found.set(ref, oid as string);
  }
  const walk = (at: string): void => {
    for (const { name } of fs.readdirSync(`/r/.git/${at}`)) {
      const ref = `${at}/${name}`;
      if (fs.lstatSync(`/r/.git/${ref}`).isDirectory) walk(ref);
      else found.set(ref, text(`/r/.git/${ref}`).trim());
    }
  };
  walk('refs');
  return found;
}

/** The n-th call of `op` on `.git` fails, or all from it on. */
async function failing(line: string, op: (typeof OPS)[number], n: number, every: boolean) {
  installMemoryFs();
  load(base, '/r');
  const fs = syncMirror();
  const before = refs();
  const config = text('/r/.git/config');
  let calls = 0;
  const real = fs[op].bind(fs) as (...args: unknown[]) => unknown;
  vi.spyOn(fs, op).mockImplementation(((path: string, ...rest: unknown[]) => {
    if (/^\/r\/\.git($|\/(?!objects))/.test(path)) {
      calls += 1;
      if (every ? calls >= n : calls === n) throw new VfsError('EDQUOT', path, `injected ${op}`);
    }
    return real(path, ...rest);
  }) as never);
  const run = await new Shell({ cwd: '/r', env: ENV }).run(`git ${line}`);
  vi.restoreAllMocks();
  const logs = ['side', 'x', 'x/y', 'p/q', 'moved', 'main'].flatMap((name) => {
    const path = `/r/.git/logs/refs/heads/${name}`;
    return fs.existsSync(path) && fs.lstatSync(path).isFile ? [text(path)] : [];
  });
  return { hit: calls >= n, before, config, run, after: refs(), logs, head: text('/r/.git/HEAD') };
}
const LOST_NAME = /not a valid object|is not a commit|invalid reference/;
type Outcome = Awaited<ReturnType<typeof failing>>;

/** `gone`: refs the line deletes or replaces; `from`: the branch it renames. */
const FORMS: Record<string, { from?: string; gone?: string[]; code?: number; out?: string }> = {
  'branch side': { code: 128 },
  'checkout -b side': { code: 128 },
  'branch new side': {},
  'branch new origin/far': {},
  'branch --track new side': {},
  'branch -u origin/far side': {},
  'branch --contains side': { out: '  side\n' },
  'branch -f side main': { gone: ['heads/side'] },
  'branch -f side origin/far': { gone: ['heads/side'] },
  'branch -m side x': { from: 'side' },
  'branch -m p/q x/y': { from: 'p/q' },
  'branch -m moved x': { from: 'moved' },
  'branch -m x': { from: 'main' },
  'branch -M main side': { from: 'main', gone: ['heads/side'] },
  'branch -M moved side': { from: 'moved', gone: ['heads/side'] },
  'branch -D side': { gone: ['heads/side'] },
  'branch -D side moved lone': { gone: ['heads/side', 'heads/moved', 'heads/lone'] },
  'branch -d merged old': { gone: ['heads/merged', 'heads/old'] },
  'branch -dr origin/far': { gone: ['remotes/origin/far'] },
};

function judge(
  line: string,
  { from, gone = [], out }: (typeof FORMS)[string],
  at: Outcome,
): string[] {
  const { before, after, config, run } = at;
  const wrong: string[] = [];
  for (const [ref, oid] of before) {
    if (after.get(ref) === oid) continue;
    if (ref === `refs/heads/${from}`) {
      if (![...after.values()].includes(oid)) wrong.push(`${ref} is lost`);
    } else if (!gone.includes(ref.slice('refs/'.length))) wrong.push(`${ref} has moved`);
    else if (/ -[fM] /.test(line) && !after.has(ref)) wrong.push(`${ref} is gone`);
    else if (after.has(ref) && !/ -[fM] /.test(line)) wrong.push(`${ref} is at another commit`);
    else if (/ -[dD]r? /.test(line)) {
      const name = ref.replace(/^refs\/(heads|remotes)\//, '');
      if (!run.stdout.includes(`${name} (was ${oid.slice(0, 7)}).`)) wrong.push(`${ref} unsaid`);
    }
  }
  // The log may name commits no ref does.
  const log = from && readFileSync(join(base, '.git/logs/refs/heads', from), 'utf8');
  if (log && !at.logs.includes(log)) wrong.push('the reflog is lost');
  const kept = from !== undefined && after.has(`refs/heads/${from}`);
  if (run.stderr.includes('is still there') && !kept) wrong.push('the old name is gone');
  if (/branch is renamed/.test(run.stderr) && kept) wrong.push('the old name is there');
  const follows = / -u | --track /.test(line);
  const isSet = text('/r/.git/config') !== config;
  if (follows && isSet !== (run.exitCode === 0)) wrong.push('the upstream is not as said');
  if (run.exitCode === 129) wrong.push('the line is blamed');
  if (run.exitCode !== 0) {
    if (run.stderr === '') wrong.push('failed in silence');
    if (LOST_NAME.test(run.stderr)) wrong.push('a failed read is said to be a lost name');
    const done = [...after].some(([ref, oid]) => before.get(ref) !== oid);
    if (done && !/ is (made|written|renamed)/.test(run.stderr))
      wrong.push('what is done is unsaid');
    if (/upstream is not set/.test(run.stderr) && text('/r/.git/config') !== config) {
      wrong.push('the upstream is set');
    }
    return wrong;
  }
  if (out !== undefined && run.stdout !== out) wrong.push('the list is not whole');
  // Told of no failure: all is done. As in git a deleted branch may leave its section, with a word.
  const left = [...gone, ...(from ? [`heads/${from}`] : [])].filter((ref) => {
    const oid = after.get(`refs/${ref}`);
    return oid !== undefined && oid === before.get(`refs/${ref}`);
  });
  if (left.length > 0) wrong.push(`${left} still there`);
  if (from === 'main' && at.head !== `ref: refs/heads/${line.split(' ').at(-1)}\n`) {
    wrong.push('HEAD does not follow');
  }
  if (/ -[dDmM]/.test(line) && text('/r/.git/config') === config && !line.includes('origin')) {
    const section = config.includes(`"${from ?? gone[0]?.slice('heads/'.length)}"`);
    if (section && !run.stderr.includes('warning: update of config-file failed')) {
      wrong.push('the section is left without a word');
    }
  }
  return wrong;
}

it.each(
  Object.keys(FORMS).flatMap((line) =>
    OPS.flatMap((op) => [[line, op, false] as const, [line, op, true] as const]),
  ),
)(
  '[fault: quota-perm-fail] git %s, %s fails at any call (from then on: %s)',
  async (line, op, every) => {
    for (let n = 1; ; n++) {
      const at = await failing(line, op, n, every);
      const wrong = judge(line, FORMS[line] as (typeof FORMS)[string], at);
      expect.soft({ n, wrong, ...(wrong.length ? { run: at.run } : {}) }).toEqual({ n, wrong: [] });
      if (at.hit) continue;
      expect(at.run.exitCode).toBe(FORMS[line]?.code ?? 0);
      break;
    }
  },
);

it('[fault: quota-perm-fail] an upstream that is not written leaves HEAD on its branch, as in git', async () => {
  for (const line of ['checkout -b far origin/far', 'checkout far', 'switch -c x origin/far']) {
    installMemoryFs();
    load(base, '/r');
    const fs = syncMirror();
    const write = fs.writeFileSync.bind(fs);
    vi.spyOn(fs, 'writeFileSync').mockImplementation((path, ...rest) => {
      if (path === '/r/.git/config') throw new VfsError('EDQUOT', path, 'injected');
      write(path, ...rest);
    });
    const { exitCode, stderr } = await new Shell({ cwd: '/r', env: ENV }).run(`git ${line}`);
    vi.restoreAllMocks();
    expect([exitCode !== 0, stderr]).toEqual([true, expect.stringContaining('injected')]);
    expect(text('/r/.git/HEAD')).toBe('ref: refs/heads/main\n');
  }
});

it.each(['checkout -b new side', 'switch -c new side'])(
  '[fault: quota-perm-fail] git %s: a read that fails is not said to be a lost name',
  async (line) => {
    for (const op of ['statSync', 'readFileBytesSync'] as const) {
      for (let n = 1; ; n++) {
        const { hit, run } = await failing(line, op, n, false);
        expect.soft({ op, n, stderr: run.stderr }).not.toMatchObject({
          stderr: expect.stringMatching(LOST_NAME),
        });
        if (!hit) break;
      }
    }
  },
);
