/** What rifty's commands write to `.git/config`, read back by the host's git. */
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import { git } from '../src/commands/git.ts';
import { makeCtx } from './_ctx.ts';
import { pair } from './_git-config-pair.ts';
import { indexOf, pair as twin } from './_git-pair.ts';

afterEach(() => resetSyncMirror());

type Pair = Awaited<ReturnType<typeof pair>>;

function sameSettings({ disk, cwd, oracle }: Pair, label: string): void {
  writeFileSync(join(cwd, 'ours'), disk.readFileBytesSync('/r/.git/config'));
  const ours = oracle('config', '--file', 'ours', '--null', '--list').stdout;
  const theirs = oracle('config', '--local', '--null', '--list').stdout;
  expect(ours.split('\0'), label).toEqual(theirs.split('\0'));
}

function random(seed: number) {
  let state = seed;
  const below = (n: number): number => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
    return ((state ^ (state >>> 13)) >>> 0) % n;
  };
  return { below, pick: <T>(from: readonly T[]): T => from[below(from.length)] as T };
}

it('40 random configs after `git config`, `remote add` and `remote remove` hold what git holds', async () => {
  const repo = await pair();
  const { config, compare, oracle } = repo;
  const { below, pick } = random(1);
  const sections = [
    ...['[core]\n\tbare = false', '[core] # mine\n\tignorecase = false', '[Core]\n# c\n\tx1 = 1'],
    ...[
      '[user]\t; me\n\tname\t= Jo',
      '[user]\n\tname = "Jo # x"\n\n',
      '[branch  "main"]\n\trebase',
    ],
    ...['[remote "p"]\n\turl = https://p.example', '[remote "p"] # c\n\tfetch = +a:b'],
    ...['[alias] # c\n\tl1 = log \\\n\t\t-1 # c', '# [remote "o"]\n; c'],
  ];
  const remote = [
    '[remote "o"]\n\turl = https://o.example\n\tfetch = +refs/heads/*:refs/remotes/o/*',
    '[remote "o"] # c\n\turl\t= \\\n  https://o.example',
    '[remote  "o"]\n; c\n\turl = "https://o.example"\n\t# c',
  ];
  const keys = ['core.ignorecase', 'core.x1', 'user.name', 'remote.o.url', 'remote.p.proxy'];
  const urls = ['https://n.example', 'https://n.example/a b"c;d#e', 'C:\\r\\', ' x '];
  const names = ['n', 'a"b', 'fix#1', 'a/b', 'A.b', 'é', "it's", 'a]b'];
  for (let i = 0; i < 40; i++) {
    const some = () => Array.from({ length: below(4) }, () => pick(sections));
    const text = [...some(), pick(remote), ...some()].join('\n') + pick(['', '\n']);
    const name = pick(names);
    const steps = [
      ...Array.from({ length: 1 + below(2) }, () => ['config', pick(keys), pick(['true', 'a #b'])]),
      ...pick([[], [['remote', 'add', name, pick(urls)]]]),
      ['remote', '-v'],
      ['remote', 'remove', 'o'],
      ...pick([[], [['remote', 'add', 'o', pick(urls)]]]),
      ['remote'],
    ];
    config(pick([text, text, text.replaceAll('\n', '\r\n')]));
    const label = JSON.stringify({ text, steps });
    for (const step of steps) {
      const key = step[0] === 'config' ? step[1] : step[1] === '-v' ? 'remote.p.url' : undefined;
      const several =
        key && oracle('config', '--local', '--get-all', key).stdout.split('\n').length > 2;
      // git lists each url of a remote, rifty the last.
      if (several && step[0] === 'remote') continue;
      try {
        await compare(several ? 5 : 0, ...step);
      } catch (error) {
        throw new Error(label, { cause: error });
      }
    }
    sameSettings(repo, label);
  }
}, 60_000);

const O = '[remote "o"]\n\turl = u\n';
it.each([
  ['a key under a commented header', `${O}[core] # c\n\tbare = false\n`, 'core.x', '1'],
  ['a key set under one already', `${O}[core] # c\n\tx = 0\n\tautocrlf = true\n`, 'core.x', '1'],
  ['a tab before =', `${O}[core]\n\tx\t= 0\n`, 'core.x', '1'],
  ['two headers on a line', `${O}[core][user]\n\tname = Jo\n`, 'core.x', '1'],
  ['the other one of two', `${O}[user][core]\n[user]\n`, 'core.x', '1'],
  ['a setting beside its header', `${O}[core] x = 0\n\tautocrlf = true\n`, 'core.x', '1'],
  ['no value, CRLF', `${O}[merge] # c\r\n\tff\r\n\tx\r\n`, 'merge.x', '1'],
  [
    'keys where the later one counts',
    `${O}[core] # c\n\tcommentChar = !\n\tcommentString = %\n`,
    'core.commentChar',
    '@',
  ],
  [
    'a section in another case',
    `[Remote "o"]\n\turl = u\n[Remote "o"] # c\n\tproxy = old\n[remote "o"]\n\tfetch = +a:b\n`,
    'remote.o.proxy',
    'new',
  ],
])('git config, remote remove and a stash beside %s', async (_, text, key, value) => {
  const repo = await pair();
  const { write, config, run, seed, disk } = repo;
  await seed();
  config(text);
  await run('config', key, value);
  await run('remote', 'remove', 'o');
  sameSettings(repo, 'settings');
  write('first', 'x\0y\r\n');
  await run('stash', 'push');
  await run('stash', 'pop');
  expect(Buffer.from(disk.readFileBytesSync('/r/first')).toString()).toBe('x\0y\r\n');
});

const OTHERS = '[alias]\n x = caf\xe9 \xc3\xa9\n[core]\r\n\tbare = false\n# \xff';
it.each([
  ['branch', '-m', 'main', 'trunk'],
  ['branch', '-D', 'x'],
  ['config', 'user.name', 'Zoë 𝄞'],
  ['remote', 'add', 'p', 'https://p.example'],
  ['remote', 'remove', 'o'],
])('git %s %s %s leaves the other lines byte for byte', async (...line) => {
  const { config, run, seed, disk, cwd } = await pair();
  await seed();
  await run('branch', 'x');
  const own = '[branch "main"]\n d = 1\n[branch "x"]\n d = 2\n[remote "o"]\n url = u\n';
  for (const text of [own + OTHERS, `\xef\xbb\xbf[user]\n\temail = e\n${own}${OTHERS}\n`]) {
    config(Buffer.from(text, 'latin1'));
    await run(...line.filter((word) => word !== undefined));
    const ours = Buffer.from(disk.readFileBytesSync('/r/.git/config'));
    expect(ours.toString('latin1')).toBe(readFileSync(join(cwd, '.git/config'), 'latin1'));
    if (line[1] === '-m') await run('branch', '-m', 'trunk', 'main');
    if (line[1] === '-D') await run('branch', 'x');
  }
});

it.each([
  ['1', '[alias][branch "x"]\n\td = keep\n[remote "o"]\n\turl = u\n'],
  ['2', '[branch "x"]\n\ta = 1\n[alias] [branch "x"]\n\tb = keep\n[core][remote "o"]\n\turl = u\n'],
])('a section whose header is not the first on its line stays, as in git: %s', async (_, text) => {
  const repo = await pair();
  const { config, run, compare, seed } = repo;
  await seed();
  for (const line of [
    ['branch', '-D', 'x'],
    ['branch', '-m', 'x', 'y'],
  ]) {
    config('');
    await run('branch', '-f', 'x', 'main');
    config(text);
    await run(...line);
    sameSettings(repo, line.join(' '));
  }
  if (text.includes('[core][remote')) await compare(1, 'remote', 'remove', 'o');
  else await run('remote', 'remove', 'o');
  sameSettings(repo, 'remote remove');
});

it('git config replaces none of several values', async () => {
  const repo = await pair();
  const { config, compare } = repo;
  config('[alias]\n\tX = a\n\tx = b\n[A "S.t"]\n\tk\n\tk = 1\n');
  await compare(5, 'config', 'Alias.X', 'c');
  await compare(5, 'config', 'a.S.t.K', '1');
  sameSettings(repo, 'refused');
});

it('remote add and remote remove refuse where git refuses', async () => {
  const repo = await pair();
  const { config, compare, run } = repo;
  // git reads the old header `[remote.O]` as remote `o`, and removes neither by it.
  config('[remote.O]\n\turl = u\n[Remote "p"]\n\turl = v\n');
  await compare(2, 'remote', 'remove', 'O');
  await compare(2, 'remote', 'remove', 'none');
  await compare(3, 'remote', 'add', 'p', 'v');
  await compare(3, 'remote', 'add', 'p', 'w');
  await compare(128, 'remote', 'add', 'a b', 'w');
  await compare(1, 'remote', 'remove', 'o');
  await compare(1, 'remote', 'remove', 'p');
  await run('remote', 'add', 'a.', 'w');
  await run('remote', 'add', 'b./c', 'w');
  await run('remote', '-v');
  sameSettings(repo, 'refused');
});

// isomorphic-git reads the setting by itself, and its reader does not know the numbers.
it.each([
  ['[core] # mine', 'false', 0],
  ['[user][core]', 'off', 0],
  ['[core]\t; c', '0', 0],
  ['[core] # mine', 'true', 1],
  ['[core]', '0x0', 0],
  ['[core]', '1k', 1],
] as const)('core.filemode under %s counts, %s', async (header, value, status) => {
  const { write, config, run, compare, seed, disk, cwd } = await pair();
  await seed();
  await run('switch', '-c', 'side');
  write('first', 'side\n');
  await run('commit', '-am', 'two');
  await run('switch', 'main');
  config(`${header}\n\tfilemode\t= ${value}\n`);
  chmodSync(join(cwd, 'first'), 0o755);
  disk.chmodSync('/r/first', 0o755);
  // Of a change of the mode alone `status` says nothing, whatever the setting.
  if (status === 0) expect(await run('status', '--porcelain')).toBe('');
  else await git(['status', '--porcelain'], makeCtx({ cwd: '/r' }).ctx);
  await compare(status, 'switch', 'side');
});

it.each(['[core]', '[core] # mine'])(
  'core.autocrlf under %s counts for `add` as in git',
  async (header) => {
    const { write, config, run, seed, disk, oracle } = await pair();
    await seed();
    write('crlf', 'a\r\nb\r\n');
    await run('add', 'crlf');
    await run('commit', '-m', 'ends');
    config(`${header}\n\tautocrlf = true\n`);
    // A blob that has its CRs already is no change, and keeps them.
    expect(await run('status', '--porcelain')).toBe('');
    const files = { bin: 'x\0y\r\n', crlf: 'a\r\nc\r\n', text: 'n\r\n' };
    for (const [file, text] of Object.entries(files)) write(file, text);
    // git warns of the text file, so only what is staged is compared.
    const { ctx, err } = makeCtx({ cwd: '/r' });
    expect(await git(['add', '.'], ctx), err()).toBe(0);
    oracle('add', '.');
    for (const file of Object.keys(files)) {
      expect(await run('show', `:${file}`), file).toBe(oracle('show', `:${file}`).stdout);
    }
    for (const op of ['push', 'pop']) await git(['stash', op], makeCtx({ cwd: '/r' }).ctx);
    for (const file of ['bin', 'crlf'] as const) {
      expect(Buffer.from(disk.readFileBytesSync(`/r/${file}`)).toString(), file).toBe(files[file]);
    }
  },
);

// What rifty wrote before it knew git's escapes: git refuses the file, a repository must not be locked by it.
it('a `\\` written without an escape before is read as it is', async () => {
  const { config } = await pair();
  config('[user]\n\tname = CORP\\jo\n[remote "o"]\n\turl = C:\\Nets\\x\n');
  for (const [args, out] of [
    [['config', 'user.name'], 'CORP\\jo\n'],
    [['remote', '-v'], 'o\tC:\\Nets\\x (fetch)\no\tC:\\Nets\\x (push)\n'],
    [['config', 'user.name', 'jo'], ''],
    [['remote', 'remove', 'o'], ''],
  ] as const) {
    const { ctx, out: said, err } = makeCtx({ cwd: '/r' });
    expect(await git([...args], ctx), err()).toBe(0);
    expect(said()).toBe(out);
  }
});

it.each([
  '[core] # mine\n\tfilemode = false',
  '[core]\n\tfilemode = 0',
  '[core]\n\tfilemode\t= no',
])('git commit <path> under %j keeps the mode of the index', async (text) => {
  const r = await twin();
  const config = new TextDecoder().decode(r.disk.readFileBytesSync('/r/.git/config'));
  r.write('.git/config', `${config}${text}\n`);
  r.write('a', 'edited\n');
  r.chmod('a', 0o755);
  await r.both('commit', '-q', '-m', 'n', 'a');
  expect(indexOf(r)).toBe(r.oracle('ls-files', '-s').stdout);
});
