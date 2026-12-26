/** `%ar`, `%f` and tab expansion against the host's git. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { expandTabs, relativeDate, subjectFileName } from '../src/commands/_git-text.ts';

const SEED = 20261224;
let home = '';

function git(args: string[], input?: string, env: Record<string, string> = {}): string {
  return execFileSync('git', args, {
    cwd: home,
    encoding: 'utf8',
    input,
    maxBuffer: 1 << 26,
    env: {
      PATH: process.env.PATH,
      HOME: home,
      LC_ALL: 'C',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      ...env,
    },
  });
}

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'rifty-git-text-'));
  git(['init', '-q', '-b', 'main']);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

/** Replaces the history of `main` by these commits, oldest first. */
function commits(list: { date?: number; message?: string }[]): void {
  const stream = list.map(
    ({ date = 1e9, message = 'x' }) =>
      `commit refs/heads/main\nauthor T <t@example.com> ${date} +0000\n` +
      `committer T <t@example.com> 1000000000 +0000\ndata ${Buffer.byteLength(message)}\n${message}\n`,
  );
  git(['fast-import', '--quiet', '--force'], `reset refs/heads/main\n${stream.join('')}`);
}

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function randomTexts(alphabet: string[], n: number, maxLength: number): string[] {
  const next = random(SEED);
  const pick = () => alphabet[Math.floor(next() * alphabet.length)] ?? '';
  return Array.from({ length: n }, () =>
    Array.from({ length: Math.floor(next() * (maxLength + 1)) }, pick).join(''),
  );
}

function compare(inputs: string[], ours: (text: string) => string, theirs: string[]): void {
  expect(theirs.length).toBe(inputs.length);
  inputs.forEach((text, i) => {
    expect(ours(text), `seed ${SEED}, input ${JSON.stringify(text)}`).toBe(theirs[i]);
  });
}

/** What git, whose clock says `now`, says of dates these many seconds ago. */
function readAges(ages: number[], now: number): string[] {
  commits(ages.map((age) => ({ date: now - age })));
  const env = { GIT_TEST_DATE_NOW: String(now) };
  return git(['log', '--reverse', '--format=%ar'], undefined, env).trimEnd().split('\n');
}

it('relativeDate: both sides of every boundary, and random ages', () => {
  const MINUTE = 60;
  const HOUR = 3600;
  const DAY = 86400;
  // The first second of a new text.
  const starts = [0, 1, 2, 60, 90];
  for (let m = 2; m < 90; m++) starts.push(m * MINUTE + 30);
  for (let h = 2; h < 36; h++) starts.push(h * HOUR + 30 * MINUTE - 30);
  // Later units start at 11:29:30 of a day; the first of them at 35:29:30.
  const days = Array.from({ length: 75 }, (_, i) => i + 1);
  for (let d = 104; d < 365; d += 30) days.push(d);
  days.push(364, 380, 410, 441, 471, 501, 532, 562, 593, 623, 653, 684, 714, 745, 1079, 1110, 1444);
  days.push(1475, 1779, 1809, 1810, 1824, 1840, 1841);
  for (let years = 5; years < 40; years++) days.push(years * 365 + 181);
  for (const d of days) starts.push(d * DAY + 11 * HOUR + 29 * MINUTE + 30);

  const next = random(SEED);
  const ages = [
    ...[-1e9, -DAY, -1],
    ...starts.flatMap((start) => (start === 0 ? [0] : [start - 1, start])),
    ...Array.from({ length: 400 }, () => Math.floor(Math.exp(next() * Math.log(56 * 365 * DAY)))),
    ...Array.from({ length: 400 }, () => Math.floor(next() * 6 * 365 * DAY)),
  ];
  const now = 1_800_000_000;
  const said = readAges(ages, now);
  ages.forEach((age, i) => {
    expect(relativeDate(now - age, now), `seed ${SEED}, ${age} seconds ago`).toBe(said[i]);
  });
});

it('subjectFileName', () => {
  const bytes = Array.from({ length: 127 }, (_, i) => String.fromCharCode(i + 1)).filter(
    (c) => c !== '\n',
  );
  const subjects = [
    ...bytes.flatMap((c) => [c, `a${c}b`, `a${c}${c}b`, `${c}b`, `a${c}`]),
    ...['', 'a b', 'feat(scope): thing, more.', 'fix: x (#123)', 'a.lock', 'a - b', 'a. .b'],
    ...['..a', 'a..', '-.a', '.-a', 'a.-', 'a-.', '../x', 'a/../b', '!.!', '...', '_.', '!!!'],
    ...['é', 'naïve café', 'Привет x', '日本', 'a🎉b', ' a ', 'ab. '.repeat(5000)],
    ...randomTexts(['a', 'Z', '0', '_', '.', '.', '-', '-', ' ', '/', '\t', '\x01', 'é'], 1500, 10),
  ];
  commits(subjects.map((message) => ({ message })));
  compare(
    subjects,
    subjectFileName,
    git(['log', '--reverse', '-z', '--format=%f']).split('\0').slice(0, -1),
  );
});

it('expandTabs', () => {
  // Every line ends in `|`: git log cuts white space at the end of a line, tabs expanded or not.
  const wide = ['日', 'カ', 'ｶ', '한', 'Ａ', '🎉', '👍🏽', '👨‍👩‍👧', '🇺🇸', '\u{20000}', '\u3000'];
  const narrow = ['é', 'e\u0301', '\u0301', '€', '…', 'я', '❤', '❤\ufe0f', '\u00a0', '\u00ad'];
  const zero = [
    '\u200b',
    '\u200d',
    '\ufeff',
    '\u064b',
    '\u0e31',
    'ᄀ',
    'ᄀ\u1161',
    '\u1160',
    '\u11ff',
  ];
  // Ends of the wide ranges and their neighbours, characters whose width is old and settled.
  const edges = [
    ...[0x10ff, 0x1100, 0x115f, 0x2328, 0x2329, 0x232a, 0x232b, 0x2e80, 0x2e99, 0x2e9a, 0x2e9b],
    ...[0x2ef3, 0x2ef4, 0x2f00, 0x2fd5, 0x3001, 0x3029, 0x302a, 0x303e, 0x303f, 0x3041, 0x3096],
    ...[0x3099, 0x309b, 0x30ff, 0x3105, 0x3131, 0x318e, 0x318f, 0x3190, 0x321e, 0x321f, 0x3220],
    ...[0x3247, 0x3248, 0x324f, 0x3250, 0xa48c, 0xa48d, 0xa490, 0xa4c6, 0xa4c7, 0xa960, 0xa97c],
    ...[0xabff, 0xac00, 0xd7a3, 0xd7a4, 0xf8ff, 0xf900, 0xfaff, 0xfb00, 0xfe10, 0xfe19, 0xfe1a],
    ...[0xfe30, 0xfe52, 0xfe53, 0xfe54, 0xfe66, 0xfe67, 0xfe68, 0xfe6b, 0xfe6c, 0xff00, 0xff01],
    ...[0xff60, 0xff61, 0xffdf, 0xffe0, 0xffe6, 0xffe7, 0x16fe0, 0x17000, 0x1b000, 0x1f1ff],
    ...[0x1f200, 0x1f202, 0x1f210, 0x1f23b, 0x1f240, 0x1f248, 0x1f249, 0x1f250, 0x1f260, 0x1f265],
    ...[0x1f266, 0x1ffff, 0x20000, 0x2fffd, 0x2fffe, 0x30000, 0x3fffd, 0x3fffe, 0x20dd],
    ...[0x1b150, 0x1b164, 0x1b170, 0x1b2fb, 0x1f21b, 0x1f22e, 0x1f230, 0x1f231, 0x1f237],
  ].map((code) => String.fromCodePoint(code));
  const unprintable = ['\x01', '\x1b', '\x7f', '\x80', '\x9f', '\r', '\ufffe', '\uffff'];
  const special = [...wide, ...narrow, ...zero, ...unprintable];
  const lines = [
    ...Array.from({ length: 18 }, (_, n) => `${'x'.repeat(n)}\t`),
    ...['no tab', 'a\tb\tc', '\t\tx', 'a\t\tb', '1234567\t\tx', '  \t  x'],
    ...[...special, ...edges].flatMap((c) => [
      `${c}\t`,
      `a\t${c}\tb\t`,
      `123456${c}\t`,
      `a\tb${c}`,
    ]),
    ...randomTexts([...special, ...'\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\tabcdefgh 12345678'], 3000, 24),
  ].map((line) => `${line}|`);
  commits([{ message: `s\n\n${lines.join('\n')}` }]);
  const shown = git(['log', '--format=medium']).trimEnd().split('\n').slice(-lines.length);
  compare(
    lines.map((line) => `    ${line}`),
    (line) => `    ${expandTabs(line.slice(4))}`,
    shown,
  );
});
