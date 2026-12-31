/**
 * `git diff` and `git apply` over random bytes, beside the host's git: a BOM, Latin-1, a lone
 * continuation byte, CR, NUL. The patch rifty prints is git's to the byte, and applying it gives the
 * same bytes. `FILES=2000` for a long run, `SEED=<n>` for another draw.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { beforeAll, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { ENV, Repo, base, load, native, root } from './_host-git.ts';

const SEED = Number(process.env.SEED ?? 0);
const FILES = Number(process.env.FILES ?? 300);

function random(seed: number): () => number {
  let state = Math.imul(seed + 1, 0x9e3779b1) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

const BOM = [0xef, 0xbb, 0xbf];
// Few, so that lines repeat and a hunk has context.
const PIECES = [
  [0x61],
  [0x62],
  [0x20],
  [0x0d],
  [0xe9],
  [0xe8],
  [0x80],
  [0xbf],
  [0xff],
  [0xc3, 0xa9],
  BOM,
];

function draw(seed: number) {
  const rand = random(seed);
  const pick = <T>(from: readonly T[]): T => from[Math.floor(rand() * from.length)] as T;
  const line = (): number[] =>
    Array.from({ length: Math.floor(rand() * 4) }, () => pick(PIECES)).flat();
  const text = (lines: number[][], lastLF: boolean): Buffer => {
    const bytes = lines.flatMap((l) => [...l, 0x0a]);
    return Buffer.from(lastLF || bytes.length === 0 ? bytes : bytes.slice(0, -1));
  };
  const lines = (): number[][] => {
    const some = Array.from({ length: Math.floor(rand() * 8) }, line);
    if (rand() < 0.4) some[0] = [...BOM, ...(some[0] ?? [])];
    if (rand() < 0.05) some.splice(Math.floor(rand() * (some.length + 1)), 0, [0x61, 0x00]);
    return some;
  };
  /** Another version: lines changed, put in, taken out. */
  const edited = (from: number[][]): number[][] => {
    const to: number[][] = [];
    for (const each of from) {
      const roll = rand();
      if (roll < 0.15) continue;
      if (roll < 0.3) to.push(line());
      else if (roll < 0.4) to.push(each[0] === 0xef ? each.slice(3) : [...BOM, ...each]);
      else to.push(each);
      if (rand() < 0.1) to.push(line());
    }
    return to;
  };
  return { rand, lines, edited, text };
}

beforeAll(() => {
  new Repo(base).mkdir('.').git('init', '-qb', 'main').write('keep', 'k\n');
  new Repo(base).git('add', '.').git('commit', '-qm', 'base');
});

let serial = 0;
/** The repository at `base` and the files, by the host's git and by rifty. */
function twin(files: Record<string, Buffer>) {
  const dir = join(root, `bytes${serial++}`);
  cpSync(base, dir, { recursive: true });
  installMemoryFs();
  const disk = syncMirror();
  const shell = new Shell({ cwd: '/r', env: ENV });
  const write = (name: string, bytes: Buffer) => {
    writeFileSync(join(dir, name), bytes);
    disk.writeFileSync(`/r/${name}`, bytes);
  };
  const remove = (name: string) => {
    rmSync(join(dir, name));
    disk.rmSync(`/r/${name}`, {});
  };
  const loaded = () => load(dir, '/r');
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(dir, name), bytes);
  return {
    dir,
    write,
    remove,
    loaded,
    host: (...args: string[]) => native(dir, args),
    /** What git prints, not decoded. */
    shown: (object: string) =>
      execFileSync('git', ['show', object], {
        cwd: dir,
        env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1' },
      }),
    /** The patch of `git <args>`, by each; `-c` settings rifty does not take go to git alone. */
    async patches(args: string[], settings: string[] = []) {
      const [verb = '', ...rest] = args;
      const ran = native(dir, [...settings, verb, '--output=p', ...rest]);
      expect(ran).toMatchObject({ code: 0, err: '' });
      const mine = await shell.run(`git ${args.map((a) => `'${a}'`).join(' ')} > p`);
      expect(mine).toMatchObject({ exitCode: 0, stderr: '' });
      return {
        git: readFileSync(join(dir, 'p')),
        rifty: Buffer.from(disk.readFileBytesSync('/r/p')),
      };
    },
    /** What rifty's shell prints for `line`. */
    async run(line: string) {
      const ran = await shell.run(`${line} > p`);
      expect(ran).toMatchObject({ exitCode: 0, stderr: '' });
      return Buffer.from(disk.readFileBytesSync('/r/p'));
    },
    listed: () =>
      disk
        .readdirSync('/r')
        .map(({ name }) => name)
        .sort(),
    /** Each applies `patch`, written to `q`. */
    async apply(patch: Buffer) {
      writeFileSync(join(dir, 'q'), patch);
      disk.writeFileSync('/r/q', patch);
      // git's warnings of white space are not rifty's (compat `apply`).
      const git = native(dir, ['-c', 'apply.whitespace=nowarn', 'apply', 'q']);
      const mine = await shell.run('git -c apply.whitespace=nowarn apply q');
      return {
        git: { code: git.code, err: git.err },
        rifty: { code: mine.exitCode, err: mine.stderr },
      };
    },
    bytes(name: string) {
      const guest = `/r/${name}`;
      return {
        git: existsSync(join(dir, name)) ? readFileSync(join(dir, name)) : undefined,
        rifty: disk.existsSync(guest) ? Buffer.from(disk.readFileBytesSync(guest)) : undefined,
      };
    },
  };
}

/** The files whose part of the patch (`diff --git` on) differs, as each prints it. */
function differing(rifty: Buffer, git: Buffer) {
  const parts = (patch: Buffer) => patch.toString('latin1').split(/(?=^diff --git )/m);
  const [mine, theirs] = [parts(rifty), parts(git)];
  return Array.from({ length: Math.max(mine.length, theirs.length) }, (_, i) => ({
    rifty: mine[i],
    git: theirs[i],
  })).filter((pair) => pair.rifty !== pair.git);
}

/**
 * git's text of an ordinary edit as rifty writes it (compat `diff`): no `index` line, both counts,
 * an empty side at line 1, nothing after `@@ … @@`.
 */
const unsaid = (patch: Buffer) => {
  const side = (start: string, count = '1') =>
    `${count === '0' && start === '0' ? 1 : start},${count}`;
  const text = patch
    .toString('latin1')
    .replace(/^index [0-9a-f]+\.\.[0-9a-f]+ \d+\n/gm, '')
    .replace(
      /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@.*$/gm,
      (_, a, n, b, m) => `@@ -${side(a, n)} +${side(b, m)} @@`,
    );
  return Buffer.from(text, 'latin1');
};

const names = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

it(`added files: the patch of ${FILES} drawn files is git's, applied gives their bytes`, async () => {
  const { rand, lines, text } = draw(SEED);
  const files: Record<string, Buffer> = {
    tBomOnly: Buffer.from(BOM),
    tBomText: Buffer.from([...BOM, 0x68, 0x69, 0x0a]),
    tLatin: Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]),
    // git looks for NUL in the first 8000 bytes alone.
    tNulInside: Buffer.concat([Buffer.alloc(7999, 0x61), Buffer.from([0x00, 0x0a])]),
    tNulAfter: Buffer.concat([Buffer.alloc(7999, 0x61), Buffer.from([0x0a, 0x00, 0x0a])]),
  };
  for (const name of names('t', FILES)) files[name] = text(lines(), rand() < 0.8);
  const repo = twin(files);
  repo.host('add', '.');
  repo.loaded();
  const { git, rifty } = await repo.patches(['diff', '--cached']);
  expect(differing(rifty, git)).toEqual([]);
  expect(rifty.equals(git)).toBe(true);

  // rifty applies no file that ends without a newline, nor a binary patch (compat `apply`).
  const applied = Object.keys(files).filter((name) => {
    const bytes = files[name] as Buffer;
    return (bytes.length === 0 || bytes.at(-1) === 0x0a) && !bytes.subarray(0, 8000).includes(0);
  });
  const { git: patch } = await repo.patches(['diff', '--cached', '--', ...applied]);
  for (const name of applied) repo.remove(name);
  expect(await repo.apply(patch)).toEqual({
    git: { code: 0, err: '' },
    rifty: { code: 0, err: '' },
  });
  for (const name of applied) {
    const { git: wrote, rifty: mine } = repo.bytes(name);
    expect([name, mine?.toString('hex')]).toEqual([name, files[name]?.toString('hex')]);
    expect(wrote?.equals(files[name] as Buffer)).toBe(true);
  }
});

it(`deleted files: the patch of ${FILES} drawn files is git's, applied deletes them`, async () => {
  const { rand, lines, text } = draw(SEED + 1);
  const files: Record<string, Buffer> = {};
  for (const name of names('t', FILES)) files[name] = text(lines(), rand() < 0.8);
  const repo = twin(files);
  repo.host('add', '.');
  repo.host('commit', '-qm', 'files');
  repo.loaded();
  for (const name of Object.keys(files)) repo.remove(name);
  const { git, rifty } = await repo.patches(['diff']);
  expect(differing(rifty, git)).toEqual([]);
  expect(rifty.equals(git)).toBe(true);

  const applied = Object.keys(files).filter((name) => {
    const bytes = files[name] as Buffer;
    return (bytes.length === 0 || bytes.at(-1) === 0x0a) && !bytes.subarray(0, 8000).includes(0);
  });
  const { git: patch } = await repo.patches(['diff', '--', ...applied]);
  for (const name of applied) repo.write(name, files[name] as Buffer);
  expect(await repo.apply(patch)).toEqual({
    git: { code: 0, err: '' },
    rifty: { code: 0, err: '' },
  });
  for (const name of applied)
    expect(repo.bytes(name)).toEqual({ git: undefined, rifty: undefined });
});

it(`edited files: the lines of ${FILES} drawn edits are git's, applied give the new bytes`, async () => {
  const { lines, edited, text } = draw(SEED + 2);
  const [before, after]: [Record<string, Buffer>, Record<string, Buffer>] = [{}, {}];
  for (const name of names('t', FILES)) {
    const was = lines();
    before[name] = text(was, true);
    after[name] = text(edited(was), true);
  }
  const repo = twin(before);
  repo.host('add', '.');
  repo.host('commit', '-qm', 'files');
  repo.loaded();
  for (const [name, bytes] of Object.entries(after)) repo.write(name, bytes);
  const { git, rifty } = await repo.patches(['diff'], ['-c', 'diff.indentHeuristic=false']);
  expect(differing(rifty, unsaid(git))).toEqual([]);

  const applied = Object.keys(after).filter(
    (name) => ![before[name], after[name]].some((b) => (b as Buffer).subarray(0, 8000).includes(0)),
  );
  const { rifty: patch } = await repo.patches(['diff', '--', ...applied]);
  for (const name of applied) repo.write(name, before[name] as Buffer);
  expect(await repo.apply(patch)).toEqual({
    git: { code: 0, err: '' },
    rifty: { code: 0, err: '' },
  });
  for (const name of applied) {
    const { git: wrote, rifty: mine } = repo.bytes(name);
    expect([name, mine?.toString('hex')]).toEqual([name, after[name]?.toString('hex')]);
    expect(wrote?.equals(after[name] as Buffer)).toBe(true);
  }
});

const latin = [0x63, 0x61, 0x66];
it.each([
  ['a BOM', [...BOM, 0x68, 0x69, 0x0a], [0x68, 0x69, 0x0a]],
  ['no BOM', [0x68, 0x69, 0x0a], [...BOM, 0x68, 0x69, 0x0a]],
  ['é in Latin-1', [...latin, 0xe9, 0x0a], [...latin, 0xe8, 0x0a]],
  ['é in UTF-8', [...latin, 0xc3, 0xa9, 0x0a], [...latin, 0xe9, 0x0a]],
  ['a lone continuation byte', [0x80, 0x0a], [0x81, 0x0a]],
])('a deletion of a file with %s leaves one whose bytes differ', async (_, was, is) => {
  const repo = twin({ f: Buffer.from(was) });
  repo.host('add', '.');
  repo.host('commit', '-qm', 'f');
  repo.loaded();
  repo.remove('f');
  const { git, rifty } = await repo.patches(['diff']);
  expect(rifty.equals(git)).toBe(true);
  repo.write('f', Buffer.from(is));
  const said = await repo.apply(rifty);
  expect(said.git).toEqual({
    code: 1,
    err: 'error: patch failed: f:1\nerror: f: patch does not apply\n',
  });
  expect(said.rifty).toEqual(said.git);
  expect(repo.bytes('f')).toEqual({
    git: Buffer.from(is),
    rifty: Buffer.from(is),
  });
});

it('git show <rev>:<path> prints the bytes of the file', async () => {
  const { rand, lines, text } = draw(SEED + 3);
  const files: Record<string, Buffer> = { tBinary: Buffer.from([0x00, 0xff, 0xfe]) };
  for (const name of names('t', 30)) files[name] = text(lines(), rand() < 0.8);
  const repo = twin(files);
  repo.host('add', '.');
  repo.host('commit', '-qm', 'files');
  repo.loaded();
  for (const [name, bytes] of Object.entries(files)) {
    expect(repo.shown(`HEAD:${name}`).toString('hex')).toBe(bytes.toString('hex'));
    expect([name, (await repo.run(`git show HEAD:${name}`)).toString('hex')]).toEqual([
      name,
      bytes.toString('hex'),
    ]);
  }
});

it.each([
  ['changed', '@@ -1,2 +1,2 @@\n-a\n+b\n x\0y\n', ''],
  ['deleted', '@@ -1,2 +0,0 @@\n-a\n-x\0y\n', 'deleted file mode 100644\n'],
])('a file with NUL is %s by a patch of text, as by git', async (_, hunk, mode) => {
  const repo = twin({ f: Buffer.from('a\nx\0y\n') });
  repo.host('add', '.');
  repo.loaded();
  const patch = `diff --git a/f b/f\n${mode}--- a/f\n+++ ${mode ? '/dev/null' : 'b/f'}\n${hunk}`;
  const said = await repo.apply(Buffer.from(patch));
  expect(said.git).toEqual({ code: 0, err: '' });
  expect(said.rifty).toEqual(said.git);
  const { git, rifty } = repo.bytes('f');
  expect(rifty).toEqual(git);
});

// git ends a name at its NUL: it writes `n`, `b`, or refuses `.git` and a name with no directory.
const added = '@@ -0,0 +1 @@\n+x\n';
it.each([
  ['the name', `--- /dev/null\n+++ b/n\0x\n${added}`],
  ['a directory', `--- /dev/null\n+++ b/.git\0x/n\n${added}`],
  ['the first directory', `--- /dev/null\n+++ b\0/n\n${added}`],
  ['the old first directory', '--- a\0/keep\n+++ b/keep\n@@ -1 +1 @@\n-k\n+x\n'],
  [
    'a name of diff --git',
    `diff --git a/n\0x b/n\0x\nnew file mode 100644\n--- /dev/null\n+++ b/n\0x\n${added}`,
  ],
  [
    'the first of an empty file',
    'diff --git a\0/n b/n\nnew file mode 100644\nindex 0000000..e69de29\n',
  ],
  [
    'the second of an empty file',
    'diff --git a/n b\0/n\nnew file mode 100644\nindex 0000000..e69de29\n',
  ],
])('a patch with a NUL in %s writes nothing', async (_, patch) => {
  const repo = twin({});
  repo.loaded();
  const { rifty } = await repo.apply(Buffer.from(patch));
  expect(rifty).toEqual({ code: 128, err: 'Not implemented: git.apply.path\n' });
  expect(repo.listed()).toEqual(['.git', 'keep', 'q']);
  expect(repo.bytes('keep').rifty?.toString()).toBe('k\n');
});

it.each(['true', 'input'])("core.autocrlf=%s: bytes and line ends are git's", async (value) => {
  const { rand, lines, edited, text } = draw(SEED + 4);
  // A lone CR or a NUL makes a file binary to the conversion: none here.
  const crlf = (some: number[][]) =>
    text(
      some.map((l) => [...l.filter((b) => b !== 0x0d && b !== 0), 0x0d]),
      true,
    );
  const [before, after]: [Record<string, Buffer>, Record<string, Buffer>] = [{}, {}];
  for (const name of names('t', 60)) {
    const was = lines();
    before[name] = crlf(was);
    after[name] = rand() < 0.8 ? crlf(edited(was)) : crlf(was);
  }
  const repo = twin(before);
  repo.host('config', 'core.autocrlf', value);
  // Its warnings are not rifty's.
  repo.host('config', 'core.safecrlf', 'false');
  repo.host('add', '.');
  repo.host('commit', '-qm', 'files');
  repo.loaded();
  for (const [name, bytes] of Object.entries(after)) repo.write(name, bytes);
  const { git, rifty } = await repo.patches(['diff'], ['-c', 'diff.indentHeuristic=false']);
  expect(differing(rifty, unsaid(git))).toEqual([]);
  for (const [name, bytes] of Object.entries(before)) repo.write(name, bytes);
  expect(await repo.apply(rifty)).toEqual({
    git: { code: 0, err: '' },
    rifty: { code: 0, err: '' },
  });
  for (const name of Object.keys(after)) {
    const { git: wrote, rifty: mine } = repo.bytes(name);
    expect([name, mine?.toString('hex')]).toEqual([name, wrote?.toString('hex')]);
  }
});
