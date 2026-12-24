/**
 * `grep` against GNU grep 3.12 in `C.UTF-8`: every generated argument list's recorded status,
 * stdout bytes and stderr (`fixtures/grep/linux.json`, `capture.mjs`).
 */
import { readFileSync } from 'node:fs';
import { NotImplementedError } from '@riftydev/io';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { grep } from '../src/commands/grep.ts';
import { Shell } from '../src/index.ts';
import type { CommandContext } from '../src/types.ts';

type Row = readonly [readonly string[], number, string, string];
const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/grep/linux.json', import.meta.url), 'utf8'),
) as { readonly files: Readonly<Record<string, string>>; readonly rows: readonly Row[] };

const latin1 = (text: string) => new Uint8Array(Buffer.from(text, 'latin1'));

function tree(): MemoryFsSync {
  const fs = new MemoryFsSync();
  for (const [name, body] of Object.entries(fixture.files)) {
    const path = `/t/${name}`;
    fs.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
    fs.writeFileSync(path, latin1(body));
  }
  return fs;
}

async function run(args: readonly string[], more: Partial<CommandContext> = {}) {
  const written = { stdout: '', stderr: '' };
  const into = (name: keyof typeof written) => ({
    write: (chunk: string | Uint8Array) => {
      written[name] += Buffer.from(chunk as Uint8Array).toString('latin1');
    },
  });
  const chunks = [latin1(fixture.files.r!)];
  const ctx: CommandContext = {
    cwd: '/t',
    env: {},
    fileSystem: tree(),
    stdout: into('stdout'),
    stderr: into('stderr'),
    stdin: { read: async () => chunks.shift() ?? null },
    ...more,
  };
  const outcome = await grep([...args], ctx).catch((error: unknown) => error);
  return { outcome, ...written };
}

describe('grep against the recorded GNU rows', () => {
  for (const [args, status, stdout, stderr] of fixture.rows) {
    it(JSON.stringify(args), async () => {
      const got = await run(args);
      const inTree = args.some((word) => /^-[a-zA-Z]*[rR]/.test(word));
      const sorted = (text: string) => (inTree ? text.split('\n').sort().join('\n') : text);
      expect([got.outcome, sorted(got.stdout), sorted(got.stderr)]).toEqual([
        status,
        stdout,
        stderr,
      ]);
    });
  }
});

describe('what grep leaves out is refused by name before any output', () => {
  const REFUSED: ReadonlyArray<readonly [readonly string[], string]> = [
    [['-P', 'a', 'r'], 'shell.grep.-P'],
    [['-z', 'a', 'r'], 'shell.grep.-z'],
    [['-b', 'a', 'r'], 'shell.grep.-b'],
    [['-Z', '-l', 'a', 'r'], 'shell.grep.-Z'],
    [['-T', 'a', 'r'], 'shell.grep.-T'],
    [['-U', 'a', 'r'], 'shell.grep.-U'],
    [['-d', 'skip', 'a', 'd'], 'shell.grep.-d'],
    [['-D', 'skip', 'a', 'r'], 'shell.grep.-D'],
    [['-V'], 'shell.grep.-V'],
    [['--help'], 'shell.grep.--help'],
    [['--label=x', 'a'], 'shell.grep.--label'],
    [['--binary-files=text', 'a', 'r'], 'shell.grep.--binary-files'],
    [['--exclude-from=pats', 'a', 'r'], 'shell.grep.--exclude-from'],
    [['--group-separator=x', '-A1', 'a', 'r'], 'shell.grep.--group-separator'],
    [['--no-group-separator', '-A1', 'a', 'r'], 'shell.grep.--no-group-separator'],
    [['--color=bad', 'a', 'r'], 'shell.grep.--color=bad'],
    [['-f', '-', 'r'], 'shell.grep.-f'],
    [['-wx', 'a', 'r'], 'shell.grep.-w -x'],
    [['-w', '-e', '', '-e', 'a', 'r'], 'shell.grep.-w'],
    [['\\(a\\)\\1', 'r'], 'shell.grep.back-reference'],
    [['-E', '(a)\\1', 'r'], 'shell.grep.back-reference'],
    [['a\\`', 'r'], 'shell.grep.buffer-anchor'],
    [['-E', '^*a', 'r'], 'shell.grep.repeated-anchor'],
    [['a\\>*', 'r'], 'shell.grep.repeated-anchor'],
    [['-E', '{2}a', 'r'], 'shell.grep.leading-interval'],
    [['-oE', '{a', 'r'], 'shell.grep.leading-brace'],
    [['-E', '^{[a-z]', 'r'], 'shell.grep.leading-brace'],
    [['-E', '(x|{)', 'r'], 'shell.grep.leading-brace'],
    [['-iE', '\\d\\b', 'r'], 'shell.grep.escaped-letter'],
    [['-f', 'bad', 'r'], 'shell.grep.-f'],
    [['-E', '(*)', 'r'], 'shell.grep.leading-operator'],
    [['-xE', 'a)', 'r'], 'shell.grep.stray-parenthesis'],
    [['-oi', '\\d', 'r'], 'shell.grep.escaped-letter'],
    [['-E', '((a{999}){999}){9}', 'r'], 'shell.grep.pattern-size'],
    [['-E', `${'('.repeat(20_000)}a${')'.repeat(20_000)}`, 'r'], 'shell.grep.pattern-size'],
  ];
  for (const [args, feature] of REFUSED) {
    it(JSON.stringify(args).slice(0, 80), async () => {
      const { outcome, stdout, stderr } = await run(args);
      expect(outcome).toBeInstanceOf(NotImplementedError);
      expect(outcome).toMatchObject({ feature });
      expect(stdout + stderr).toBe('');
    });
  }

  it('other colours than the default ones', async () => {
    const env = { GREP_COLORS: 'mt=01;32' };
    const { outcome } = await run(['--color=always', 'a', 'r'], { env });
    expect(outcome).toMatchObject({ feature: 'shell.grep.GREP_COLORS' });
    expect(await run(['a', 'e'], { env })).toEqual({ outcome: 1, stdout: '', stderr: '' });
  });
});

it('a range of characters outside ASCII works, where grep in C.UTF-8 has none', async () => {
  const { outcome, stdout } = await run(['-o', '[à-ü]', 'r']);
  expect({ outcome, stdout }).toEqual({ outcome: 0, stdout: 'Ã©\nÃ©\n' });
});

it('a list of 20000 lines is searched for, and its warnings come before no refusal', async () => {
  const fs = tree();
  const list = Array.from({ length: 20_000 }, (_, i) => `src/some-directory/file${i}.ts\n`);
  fs.writeFileSync('/t/list', latin1(list.join('')));
  fs.writeFileSync('/t/names', latin1(`${list[7]}zz\n${list[19_999]}`));
  for (const options of ['-Fxf', '-f', '-Fif']) {
    const { outcome, stdout } = await run([options, 'list', 'names'], { fileSystem: fs });
    expect([outcome, stdout]).toEqual([0, list[7]! + list[19_999]!]);
  }
  expect(await run(['-vFxf', 'list', 'names'], { fileSystem: fs })).toMatchObject({
    stdout: 'zz\n',
  });
  const refused = await run(['-E', '-e', '*a', '-e', '((a{999}){999}){9}', 'r']);
  expect(refused.outcome).toMatchObject({ feature: 'shell.grep.pattern-size' });
  expect(refused.stderr).toBe('');
});

it('a list is searched for, however its lines begin', async () => {
  const fs = tree();
  const nested = Array.from({ length: 2000 }, (_, i) => 'a'.repeat(i + 1));
  const apart = Array.from({ length: 130_000 }, (_, i) => `x${String(i).padStart(6, '0')}`);
  for (const lines of [nested, apart]) {
    fs.writeFileSync('/t/list', latin1(`${lines.join('\n')}\n`));
    fs.writeFileSync('/t/names', latin1(`${lines[1234]}\nzz\n`));
    const { outcome, stdout } = await run(['-Fxf', 'list', 'names'], { fileSystem: fs });
    expect([outcome, stdout]).toEqual([0, `${lines[1234]}\n`]);
  }
});

it('a match is found in a long word that has none', { timeout: 10_000 }, async () => {
  const fs = tree();
  fs.writeFileSync('/t/long', latin1(`${'a'.repeat(400_000)};x=1\n`));
  for (const options of ['-o', '-ow']) {
    const got = await run([options, '[a-z]*=[0-9]*', 'long'], { fileSystem: fs });
    expect([got.outcome, got.stdout]).toEqual([0, 'x=1\n']);
  }
});

it('a line of a million matches prints', async () => {
  const fs = tree();
  fs.writeFileSync('/t/long', latin1('a b '.repeat(250_000)));
  const { outcome, stdout } = await run(['-o', '[ab]', 'long'], { fileSystem: fs });
  expect([outcome, stdout.length]).toEqual([0, 1_000_000]);
});

describe('typed lines', () => {
  const FOUND = 'd/a.ts:2:export const bar = foo(1, 2);\nd/a.ts:3:// TODO: foo\n';
  const LINES: ReadonlyArray<readonly [string, string]> = [
    ['cat m | grep -A1 "foo 1"', 'foo 1\ntwo\n'],
    ['cat m | grep -v "foo\\|e$" | head -2', 'two\nfour\n'],
    ['grep -rnE "foo\\(|TODO" d --include="*.ts" | grep -v import', FOUND],
  ];
  for (const [line, stdout] of LINES) {
    it(line, async () => {
      const result = await new Shell({ cwd: '/t', fileSystem: tree() }).run(line);
      expect(result).toMatchObject({ exitCode: 0, stdout, stderr: '' });
    });
  }
});
