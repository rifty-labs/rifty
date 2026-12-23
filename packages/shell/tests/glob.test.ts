/**
 * Glob expansion via the public `Shell` (ADR-0091 part 2). Each
 * case pins a specific failure mode: unquoted `*`/`?`/`[…]` expand sorted from
 * the cwd; a QUOTED glob stays literal (quote provenance is load-bearing); a
 * no-match glob stays literal (bash nullglob-off); dotfiles need an explicit
 * leading dot; a dir-prefixed glob expands within that dir. `echo` joins its
 * operands with single spaces, so a sorted-space-joined stdout is the contract.
 */

import {
  MemoryFsSync,
  linkView,
  mountedLinkRealm,
  resetSyncMirror,
  setSyncMirror,
} from '@riftydev/vfs/internal';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';

const enc = new TextEncoder();

/** Install a fresh in-memory mirror seeded with `files` before each test. */
function seed(files: Record<string, string>): void {
  const fs = new MemoryFsSync();
  for (const [path, content] of Object.entries(files)) {
    const dir = path.slice(0, path.lastIndexOf('/')) || '/';
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path, enc.encode(content));
  }
  setSyncMirror(fs);
}

beforeEach(() => resetSyncMirror());
afterEach(() => resetSyncMirror());

it('unquoted *.ts expands to matching names, sorted ascending', async () => {
  // Failure mode: not expanding the glob (echoing `*.ts` literally), or wrong order.
  seed({ '/b.ts': '', '/a.ts': '', '/c.js': '' });
  const sh = new Shell({ cwd: '/' });
  const { stdout } = await sh.run('echo *.ts');
  expect(stdout).toBe('a.ts b.ts\n');
});

it('quoted "*.ts" stays literal (quote provenance suppresses expansion)', async () => {
  // Failure mode: expanding a quoted glob (would break `grep "*.ts"`-style usage).
  seed({ '/a.ts': '', '/b.ts': '' });
  const sh = new Shell({ cwd: '/' });
  const { stdout } = await sh.run('echo "*.ts"');
  expect(stdout).toBe('*.ts\n');
});

it('a glob with zero matches stays literal (bash nullglob-off)', async () => {
  // Failure mode: emitting an empty arg (or nothing) when no file matches.
  seed({ '/a.ts': '' });
  const sh = new Shell({ cwd: '/' });
  const { stdout } = await sh.run('echo *.xyz');
  expect(stdout).toBe('*.xyz\n');
});

it('[ab]* char class expands only names starting a or b', async () => {
  // Failure mode: treating `[ab]` literally, or matching `c…`.
  seed({ '/apple': '', '/berry': '', '/cherry': '' });
  const sh = new Shell({ cwd: '/' });
  const { stdout } = await sh.run('echo [ab]*');
  expect(stdout).toBe('apple berry\n');
});

it('?.ts matches exactly one char before .ts', async () => {
  // Failure mode: `?` matching zero or >1 chars.
  seed({ '/a.ts': '', '/ab.ts': '', '/x.ts': '' });
  const sh = new Shell({ cwd: '/' });
  const { stdout } = await sh.run('echo ?.ts');
  expect(stdout).toBe('a.ts x.ts\n');
});

it('a dir-prefixed glob expands within that directory, prefix preserved', async () => {
  // Failure mode: losing the `sub/` prefix or globbing from the wrong dir.
  seed({ '/sub/a.ts': '', '/sub/b.ts': '', '/sub/c.js': '', '/top.ts': '' });
  const sh = new Shell({ cwd: '/' });
  const { stdout } = await sh.run('echo sub/*.ts');
  expect(stdout).toBe('sub/a.ts sub/b.ts\n');
});

it('an unquoted glob does NOT match dotfiles unless the pattern leads with a dot', async () => {
  // Failure mode: `*` matching `.hidden` (bash requires an explicit leading dot).
  seed({ '/.hidden.ts': '', '/visible.ts': '' });
  const sh = new Shell({ cwd: '/' });
  const { stdout } = await sh.run('echo *.ts');
  expect(stdout).toBe('visible.ts\n');
});

// Answers: live bash 5.3 over the same tree.
it('follows links to directories in any segment', async () => {
  const fs = new MemoryFsSync();
  for (const dir of ['/src/lib', '/docs']) fs.mkdirSync(dir, { recursive: true });
  for (const file of ['/src/index.ts', '/src/lib/index.ts', '/docs/index.ts', '/index.ts'])
    fs.writeFileSync(file, enc.encode(''));
  fs.symlinkSync('src/lib', '/l');
  fs.symlinkSync('gone', '/d');
  fs.symlinkSync('index.ts', '/f');
  const sh = new Shell({ cwd: '/', fileSystem: fs });
  for (const [pattern, expected] of [
    ['*/index.ts', 'docs/index.ts l/index.ts src/index.ts'],
    ['*/.', 'docs/. l/. src/.'],
    ['*/../*.ts', 'docs/../index.ts l/../index.ts src/../index.ts'],
    ['d* d/* f/*', 'd docs d/* f/*'],
    ['l/../*', 'l/../index.ts l/../lib'],
    ['*/*/', 'src/lib/'],
  ] as const)
    expect((await sh.run(`echo ${pattern}`)).stdout, pattern).toBe(`${expected}\n`);
});

it('globs a command name', async () => {
  seed({ '/echo': '' });
  expect((await new Shell({ cwd: '/' }).run('e* hi')).stdout).toBe('hi\n');
});

it('braces are bash’s: a sh line keeps them, as dash', async () => {
  seed({ '/src/index.ts': '' });
  const sh = new Shell({ cwd: '/', shName: 'sh' });
  expect((await sh.run('echo {a,b} */index.ts {1..3}')).stdout).toBe('{a,b} src/index.ts {1..3}\n');
});

// Not in the live corpus: bash 5.2 reads a `..` beside a nested brace otherwise (`..a ..b`).
it('a broken range is text around the braces in it, as bash 5.3', async () => {
  const { stdout } = await new Shell({ cwd: '/' }).run('echo {..{a,b}} /{{1..3}..b}3 {a..{b,c}}z');
  expect(stdout).toBe('{..a} {..b} /{1..b}3 /{2..b}3 /{3..b}3 {a..b}z {a..c}z\n');
});

it('refuses a brace range too large for a tab by name', async () => {
  await expect(new Shell({ cwd: '/' }).run('echo {1..99999999}')).rejects.toThrow(
    'shell.brace-expansion',
  );
});

it('sorts by UTF-8 bytes even when the VFS returns UTF-16 order', async () => {
  seed({ '/😀': '', '/\uE000': '' });
  expect((await new Shell().run('echo *')).stdout).toBe('\uE000 😀\n');
});

for (const pattern of ['link/*', '*/']) {
  it(`propagates a namespace refusal when expanding ${pattern}`, async () => {
    const fs = new MemoryFsSync();
    fs.mkdirSync('/store', {});
    fs.symlinkSync('/home', '/store/link');
    const fileSystem = linkView(fs, {
      realm: mountedLinkRealm([{ guest: '/home/project', owner: '/store' }]),
    });
    const sh = new Shell({ cwd: '/store', fileSystem });
    await expect(sh.run(`echo ${pattern}`)).rejects.toThrow('vfs.links.realm-target-unbacked');
  });
}
