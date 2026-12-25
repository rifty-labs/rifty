/** `test` / `[` of a line against live bash 5 and dash 0.5.12: random words, every operator. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryFsSync, linkView, socketTarget } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { evaluateTest } from '../src/test-expression.ts';

const WORDS =
  '! ! ( ) -a -a -o -o = == != < > -eq -lt -f -d -n -z -x f d e nope a b 1 2 -1 03 "" "" -q é'
    .split(' ')
    .map((word) => (word === '""' ? '' : word));

/** Deterministic: a red names its row again. */
function random(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return (state >>> 8) % below;
  };
}

const next = random(Number(process.env.RIFTY_TEST_SEED ?? 7));
const cases = Array.from({ length: Number(process.env.RIFTY_TEST_FUZZ ?? 1500) }, () =>
  Array.from({ length: next(8) }, () => WORDS[next(WORDS.length)]!),
);
cases.push(
  ['9223372036854775807', '-gt', '9223372036854775806'],
  ['9223372036854775808', '-gt', '1'],
  [' 3 ', '-eq', '3'],
  ['+3', '-eq', '3'],
  ['0x3', '-eq', '3'],
  ['', '-eq', '0'],
  ['1.5', '-gt', '1'],
  ['é', '<', 'z'],
  // `!` is of one operand.
  ['!', '', '-a', 'b', '-a', 'c'],
  // A group left open: `[` names its `]`.
  ['(', 'a', '-a', 'b'],
  ['(', '1', '=', 'b'],
  ['a', '-a', '(', 'b'],
  ['a', '-a', '(', 'b', '1', '2'],
  ...[
    '-e',
    '-r',
    '-w',
    '-x',
    '-s',
    '-L',
    '-h',
    '-b',
    '-c',
    '-p',
    '-S',
    '-g',
    '-u',
    '-k',
    '-O',
  ].flatMap((op) =>
    ['f', 'e', 'd', 'l', 'l/', 'nope', '', '.', 'd/', 'f/', '/dev/null'].map((on) => [op, on]),
  ),
  ...['l', 'f', 'd', 'nope'].flatMap((a) => ['f', 'd/../f', 'nope'].map((b) => [a, '-ef', b])),
);

const no = (): boolean => false;

function seeded(): MemoryFsSync {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/w/d', { recursive: true });
  fs.writeFileSync('/w/f', new Uint8Array([120]));
  fs.writeFileSync('/w/e', new Uint8Array(0));
  fs.symlinkSync('f', '/w/l');
  return fs;
}

const BASH = process.env.RIFTY_TEST_BASH ?? '/bin/bash';
const version = spawnSync(BASH, ['--version'], { encoding: 'utf8' }).stdout ?? '';
const shells = [
  ['bash', BASH, version.includes('version 5.')],
  ['dash', '/bin/dash', spawnSync('/bin/dash', ['-c', ':']).status === 0],
] as const;
/** 5.3 misreads a lone word in parentheses (test-expression.ts): those rows are 5.2's. */
const skipped = (words: readonly string[]): boolean =>
  version.includes('version 5.3') && words.length > 4 && words.includes('(');

it('reads a word in parentheses as itself', () => {
  const at = { fs: seeded(), cwd: '/w', program: no, terminal: no, variable: no, option: no };
  for (const bash of [true, false])
    expect(
      [
        ['', '-o', '(', 'a', ')'],
        ['e', '-a', '(', '', ')'],
        ['(', '(', 'a', ')', ')'],
      ].map((words) => evaluateTest('test', words, { bash, ...at }).status),
    ).toEqual([0, 1, 0]);
});

// Live bash 5.2 and dash 0.5.12: the same.
it('knows a path socket', () => {
  const fs = linkView(seeded());
  fs.symlinkSync(socketTarget('realm.1', 0o755), '/w/s');
  const at = { fs, cwd: '/w', program: no, terminal: no, variable: no, option: no };
  expect(
    ['-S', '-e', '-f', '-L', '-s'].map(
      (op) => evaluateTest('test', [op, 's'], { bash: true, ...at }).status,
    ),
  ).toEqual([0, 0, 1, 1, 1]);
  expect(evaluateTest('test', ['-S', 'f'], { bash: true, ...at }).status).toBe(1);
});

// Live bash 5.2 and 5.3: the same.
it('reads 20000 parentheses in one another', () => {
  const at = { fs: seeded(), cwd: '/w', program: no, terminal: no, variable: no, option: no };
  const of = (word: string) => Array<string>(20_000).fill(word);
  const words = [...of('('), 'x', '=', 'x', ...of(')')];
  expect(evaluateTest('test', words, { bash: true, ...at })).toEqual({ status: 0 });
});

for (const [dialect, path, present] of shells)
  describe.runIf(process.platform === 'linux' && present)(`test vs live ${dialect}`, () => {
    it.each(['test', '['] as const)(
      'gives each row of `%s` its status and message',
      (name) => {
        const cwd = mkdtempSync(join(tmpdir(), 'rifty-test-expression-'));
        try {
          const quoted = cases.map((words) =>
            [name, ...words.map((word) => `'${word}'`), ...(name === '[' ? [']'] : [])].join(' '),
          );
          const script = `umask 022; mkdir d; printf x > f; : > e; ln -s f l
exec 2>&1
${quoted
  // dash 0.5.12 reads past its words on some malformed rows and dies.
  .map((line) => `${dialect === 'dash' ? `(${line})` : line} </dev/null; echo "=$?"`)
  .join('\n')}`;
          const run = spawnSync(path, ['-s'], {
            cwd,
            input: script,
            encoding: 'utf8',
            maxBuffer: 1 << 28,
            env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
          });
          const live = run.stdout
            .replace(/^\S+: (?:line )?\d+: /gmu, '')
            // bash 5.2's wording.
            .replaceAll('integer expression expected', 'integer expected')
            .split(/(?<==\d+)\n/u);
          const fs = seeded();
          const differ = cases.flatMap((words, i) => {
            const { status, message } = evaluateTest(name, name === '[' ? [...words, ']'] : words, {
              bash: dialect === 'bash',
              fs,
              cwd: '/w',
              program: no,
              terminal: no,
              variable: no,
              option: no,
            });
            if (live[i]?.endsWith('=139') || (dialect === 'bash' && skipped(words))) return [];
            const own = `${message === undefined ? '' : `${message}\n`}=${status}`;
            return own === live[i] ? [] : [{ row: quoted[i], own, live: live[i] }];
          });
          expect(differ).toEqual([]);
        } finally {
          rmSync(cwd, { recursive: true, force: true });
        }
      },
      60_000,
    );
  });
