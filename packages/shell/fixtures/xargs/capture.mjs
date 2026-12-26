// Records GNU xargs over the lines below and seeded random ones: exit status, stdout and stderr, in
// the C locale. `BIN`: a directory with GNU printf, echo, cat, env, true, and `exits`: `exit $1`.
// `BIN=… node capture.mjs > linux.json`, then `biome format`.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const XARGS = process.env.XARGS ?? '/usr/bin/xargs';
const files = { in: '1 2\n', "a'b": '' };
/** [input, …arguments]. */
const SHOW = ['printf', '[%s]'];
const some = 'a b\nc d\n';
const rows = [
  ['a b c'],
  ['a b', '-n1'],
  ['', 'echo', 'hi'],
  [' \n \n', 'echo', 'hi'],
  ['', '-r', 'echo', 'hi'],
  ['', '-I{}', 'echo', '{}'],
  // Quotes, blanks, ends.
  ...[
    'a \'b c\' "d e" f\\ g h\\\\',
    "it's\n",
    'a "b\n',
    'x y\n"b\nc"',
    'a\\',
    '\'\' a "" b\n',
    "a ''",
    "''",
    "'",
    "a '",
    'a "',
    '\\',
    'a \\',
    'a\fb\vc d',
    '\f\v\ra\r\nb',
    'a \\\nb',
    'a\\ b\\\nc',
    'a\' b\'c"d e"',
    'a\0b c\n',
    'é ü\n',
  ].flatMap((input) => [
    [input, ...SHOW],
    [input, '-n1', ...SHOW],
    [input, '-I{}', ...SHOW, '<{}>'],
    [input, '-L1', ...SHOW],
    [input, '-0', ...SHOW],
    [input, '-d', '\\n', ...SHOW],
  ]),
  // Lines and the end string.
  ...[
    'a b\nc d\ne\n',
    'a b \nc d\n\ne\n',
    'a\\ \nb\nc',
    'a b EOF c\n',
    'EOF',
    'a\nEOF x\nb',
  ].flatMap((input) =>
    ['-L1', '-L2', '-l', '-l2', '-n2', '-EEOF', '-eEOF', '--eof=EOF', '-e'].flatMap((option) => [
      [input, option, ...SHOW],
      [input, '-E', 'EOF', option, ...SHOW],
    ]),
  ),
  // Which of `-I`, `-L`, `-n` holds.
  ...[
    '-I{} -L1',
    '-I{} -l',
    '-I{} -n1',
    '-I{} -n2',
    '-I{} -n1 -n2',
    '-I{} -L1 -n1',
    '-L1 -n1 -I{}',
    '-L1 -I{}',
    '-l -I{}',
    '-n1 -I{}',
    '-n2 -i',
    '-n1 -L1 -n2',
    '-n1 -l',
    '-L1 -l',
    '-l1 -n1',
    '--replace --max-args=2',
    '--replace=X',
    '-iX',
    '-E EOF -0',
    '-0 -E EOF',
    '-0 -E ',
    '-I{} -L0',
    '-n2 -l0',
  ].map((options) => [some, ...options.split(' '), ...SHOW, 'X{}']),
  // `-I`.
  ['a b\nc\n', '-I{}', ...SHOW, '{}{}', 'z', '{', ''],
  ['  a b  \n\n"c d"\n', '-I{}', ...SHOW, '{}'],
  ['a', '-I{}', '{}', 'x'],
  ['a', '-I', '', 'echo', 'x'],
  ['abc\n', '-I', '', 'echo', ''],
  ['abc\n', '-I', '', 'echo', '', ''],
  ['1234567\n', '-s12', '-I', '', 'echo', ''],
  ['1234567\n', '-s13', '-I', '', 'echo', ''],
  ['1234567\n', '-s8', '-I', '', 'echo', ''],
  ['1234567\n', '-s9', '-I', '', 'echo', ''],
  ['1234567\n', '-s8', '-I', '', 'echo', '', ''],
  ['\0a\0', '-0', '-I', '', 'echo', ''],
  ["''\n", '-s1', '-I{}', '', ''],
  ...[['-n2'], ['-n1'], ['-L1'], ['-I', 'x']].map((then) => [some, '-I', '', ...then, 'echo', 'x']),
  ['a\0b\0', '-I{}', ...SHOW, '<{}>x', 'y'],
  // Delimiters.
  ...['a b\0c\nd\0', 'a\0\0b', 'a b,c\n', 'a\\b', 'a\tb', 'aAb'].flatMap((input) =>
    ['-0', '-d,', '-d\\0', '-d\\\\', '-d\\', '-d\\t', '-d\\x41', '-d\\101', '-d\\x', '-dA'].map(
      (option) => [input, option, '-n1', ...SHOW],
    ),
  ),
  ...['ab', '', '\\q', '\\x414', '\\xfff', '\\777', '\\1x', '\\tx', '\\8', 'é'].map((delimiter) => [
    'a',
    '-d',
    delimiter,
    ...SHOW,
  ]),
  ['a b c', '-d', 'a', '-0', ...SHOW],
  ['a b c', '-0', '-d', 'a', ...SHOW],
  // Sizes.
  ...['a b', 'a b c d e f', 'aaa bbb\nccc d\n', 'abcdefghijk', 'aaaa\n', 'éé é'].flatMap((input) =>
    ['-s1', '-s5', '-s6', '-s7', '-s9', '-s10', '-s12'].flatMap((size) => [
      [input, size, 'echo'],
      [input, size, '-x', 'echo'],
      [input, size, '-x', '-n3', 'echo'],
      [input, size, '-n3', 'echo'],
      [input, size, '-L2', 'echo'],
      [input, size, '-I{}', 'echo', '{}{}'],
    ]),
  ),
  // Numbers and options that are none.
  ...[
    '-n0',
    '-nx',
    '-n 1x',
    '-n -1',
    '-n 0x2',
    '-n 02',
    '-n +2',
    '-n 99999999999999999999',
    '-l0',
    '-lx',
    '-L0',
    '-L x',
    '--max-lines=x',
    '-s0',
    '-sx',
    '-P x',
    '-P -1',
    '-P 99999999999999999999',
    '--max-args',
    '--max-args=1',
    '--max=1',
    '--m',
    '--verbose=1',
    '--nope',
    '-Z',
    '-0Z',
    '-rt',
    '--null',
    '--delimiter=a',
    '--no-run-if-empty --verbose',
    '--exit',
    '--',
    '-n1 -- ',
    '-a',
    '-a nope',
    '-a in',
    '-a.',
    "-aa'b",
    '--arg-file=in',
    '-a -',
  ].map((options) => ['a b', ...options.split(' '), 'echo', '-n', 'x']),
  // How the runs end, and what they read.
  ['3 0 7', '-n1', 'exits'],
  ['1 255 0', '-n1', 'exits'],
  ['126', '-n1', 'exits'],
  ['127 1', '-n1', 'exits'],
  ['1 2', '-n1', 'nosuch'],
  ['1 2', '-n1', '.'],
  ['1', 'cd'],
  ['1', ''],
  ['1', '-t', 'nosuch'],
  ["1 'b", 'nosuch'],
  ['X=1', 'env', 'printf', '%s'],
  ['a', 'cat', '-'],
  ['a', 'cat'],
  ['STD', '-a', 'in', 'cat', '-'],
  // `-t`.
  ['a b\n', '-t', '-I{}', 'echo', '{} z', 'q r', ''],
  [
    "a'b\"c\0a'b$\0a\nb\0a\tb'c\0\x01\0a\rb\0\x7f\0é\0'\0a!'b\0a'b\0{\0}\0{a}\0a{'b\0#a\0a#\0a#'b\0~a'b\0a\x1b1\0-\0@'",
    '-0',
    '-t',
    '-n1',
    'true',
  ],
  ["André's\0путь'файл\0é'\n\0", '-0t', '-n1', 'true'],
  ...[...' !"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~'].map((c) => [
    `${c}\0a${c}b\0'${c}\0`,
    '-0t',
    '-n1',
    'true',
  ]),
];

/** Random inputs under random options. */
let state = 11;
const below = (limit) => {
  state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
  return (state >>> 8) % limit;
};
const pick = (from) => from[below(from.length)];
const PIECES = [...'abE \n\n\t\'"\\', "'x y'", '"z\\ w"', 'E\n', '\n\n', '\0', '\r', ' E ', 'é'];
const OPTIONS = ['-n1', '-n2', '-n3', '-L1', '-L2', '-l1', '-I{}', '-i', '-EE', '-0', '-d,', '-db'];
OPTIONS.push('-x', '-r', '-t', '-s16', '-s20', '-s40', '-e');
for (let i = 0; i < 400; i++) {
  const input = Array.from({ length: below(16) }, () => pick(PIECES)).join('');
  const options = Array.from({ length: below(4) }, () => pick(OPTIONS));
  rows.push([input, ...options, ...pick([['echo'], SHOW, [...SHOW, '<{}>', '{}{}'], []])]);
}

const cwd = mkdtempSync(join(tmpdir(), 'xargs-'));
mkdirSync(join(cwd, 'd'));
for (const [name, text] of Object.entries(files)) writeFileSync(join(cwd, name), text);
const recorded = rows.map(([input, ...args]) => {
  const run = spawnSync(XARGS, args, {
    argv0: 'xargs',
    cwd,
    input,
    encoding: 'utf8',
    env: { PATH: process.env.BIN },
  });
  return [input, args, run.status, run.stdout, run.stderr];
});
rmSync(cwd, { recursive: true });
const version = spawnSync(XARGS, ['--version'], { encoding: 'utf8' }).stdout.split('\n')[0];
if (!version.includes('GNU findutils')) throw new Error(version);
console.log(JSON.stringify({ recorded: version, files, rows: recorded }));
