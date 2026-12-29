import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';

const gnu = (name: string) =>
  existsSync(`/usr/bin/gnu${name}`) ? `/usr/bin/gnu${name}` : `/usr/bin/${name}`;
const names = ['tr', 'cut', 'mktemp', 'ln', 'date', 'nproc'];
const live =
  process.platform === 'linux' &&
  names.every((name) => spawnSync(gnu(name), ['--version']).stdout?.includes('GNU'));
const commands = names.map((n) => `${n}() { (exec -a ${n} ${gnu(n)} "$@"); }`).join('\n');

function guest(dir = '/tmp', LC_ALL = 'C') {
  const fs = linkView(new MemoryFsSync());
  fs.mkdirSync(dir, { recursive: true });
  return { fs, shell: new Shell({ fileSystem: fs, cwd: dir, env: { TMPDIR: dir, LC_ALL } }) };
}

describe.runIf(live)('small commands against GNU', () => {
  it.each([
    'tmp=$(mktemp -d); test -n "$tmp" && touch "$tmp/x" && test -f "$tmp/x" && echo ok',
    'a=$(mktemp); test -f "$a" && echo ok',
    'a=$(mktemp -t name.XXXXXX); test -f "$a" && echo ok',
    'mkdir d; a=$(mktemp -p d name.XXX); test -f "$a" && dirname "$a"',
    'mktemp bad',
    'mktemp -d -p missing',
    'mktemp -t dir/name.XXX',
    'ln -s missing link; readlink link',
    'mkdir d; ln -s / d',
    'mkdir d; ln -sf / d',
    'touch f; ln -s foo f; ln -sf bar f; readlink f',
    'touch f; ln -sf f f; test -f f',
    'mkdir d; ln -s d link; ln -sf x link; readlink d/x; ln -sfn y link; readlink link',
    'ln -s x nope/l',
    'echo a,b,c | cut -d, -f2-,1',
    'echo origin/main | cut -d/ -f2',
    "printf 'héllo\\nfoo' | cut -c2 | tr -d x",
    "printf 'x,,y,\\nz\\n' | cut -sd, -f2,4",
    "printf 'one\\ntwo\\n' | cut -c-2,2-3",
    "printf 'one\\ntwo\\n' | cut -d: -f3",
    'cut -f0',
    'cut -c3-1',
    'cut -f1 missing',
    "cut -f1 'missing file'",
    'cut -c1--3',
    'cut -f2-0',
    'cut -c2-a,3',
    'cut -f18446744073709551616',
    'cut -f1 -f2',
    'date -I -I',
    'ln -s f l; touch f; ln -sf l f; test -f f',
    'ln -sfn new nope/; test ! -L nope',
    'echo old > f; ln -sf "" f; cat f',
    'mkdir d; ln -s foo d; readlink d/foo',
    'nproc extra',
    'tr a',
    'tr -ds a',
    "tr '[:digit:]' '[:lower:]'",
    "echo a | tr '[:space:]' '_'",
    'mktemp -p nope abc.XXXXXX',
    'mktemp -p d /absolute.XXXX',
    'mktemp -d -p missing name.XXXXXX',
    'mktemp foo.XXX/bar',
    'mktemp -d dir.XX',
    'a=$(mktemp \'here.XXXX.txt\'); test -f "$a" && dirname "$a"',

    "printf 'aAé\\n' | tr '[:lower:]' '[:upper:]'",
    "printf 'x\\0y\\0' | tr '\\0' '\\n'",
    "printf 'AA   BB' | tr -s ' '",
    "printf 'ab  34.2' | tr -cd '[:digit:]'",
    "echo abc123 | tr -cs '[:alnum:]' '_'",
    "echo 'x12xx' | tr -ds '[:digit:]' x",
    'echo HELLO | tr A-Z a-z',
    "echo 'xxxyy' | tr -s xy ab",
    "echo 'foo    bar' | tr -d ' '",
    'date -u',
    'date -u +%Z',
    'date -u +%Y-%m-%d',
    'date +alpha%Y%m%d',
    "date +'%B %d, %Y'",
    'date -I',
  ])('%s', async (line) => {
    const dir = mkdtempSync(join(tmpdir(), 'small-'));
    try {
      const env = { LC_ALL: 'C', TZ: process.env.TZ, TMPDIR: dir, PATH: '/usr/bin:/bin' };
      const read = () =>
        spawnSync('/bin/bash', ['-c', `${commands}\n${line}`], {
          env,
          cwd: dir,
          encoding: 'utf8',
        });
      const { shell } = guest(dir);
      const expected = read();
      const result = await shell.run(line);
      expect(result).toMatchObject({ stderr: expected.stderr, exitCode: expected.status });
      // Midnight may fall between the two clocks.
      if (line.startsWith('date '))
        expect([expected.stdout, read().stdout]).toContain(result.stdout);
      else expect(result.stdout).toBe(expected.stdout);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

it('creates private, distinct entries, even without TMPDIR', async () => {
  const { fs, shell } = guest();
  const result = await shell.run('unset TMPDIR; mktemp; mktemp -d; mktemp');
  expect(result.exitCode).toBe(0);
  const paths = result.stdout.trim().split('\n');
  expect(new Set(paths).size).toBe(3);
  expect(
    paths.map((p) => {
      expect(p).toMatch(/^\/tmp\/tmp\.[a-zA-Z0-9]{10}$/);
      return fs.statSync(p).mode! & 0o777;
    }),
  ).toEqual([0o600, 0o700, 0o600]);
});

it.each([
  'ln f link',
  'ln --s f link',
  'cut --c 1',
  "tr a '[\\n*]'",
  'date +%N',
  'ln -s f link -r',
  'mktemp -u',
  'date -d yesterday',
  'cut -f1 --output-delimiter=x',
  'tr -t a b',
  'nproc --all',
])('refuses %s before acting', async (line) => {
  const { fs, shell } = guest();
  const result = await shell.run(line, {
    stdin: {
      read: async () => {
        throw new Error('unsupported operation read stdin');
      },
    },
  });
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr).toContain(`Not implemented: shell.${line.split(' ')[0]}`);
  expect(fs.readdirSync('/tmp')).toEqual([]);
});

describe.runIf(live)('binary input, one byte per read', () => {
  for (const [cmd, ...args] of [
    ['tr', '-cs', '[:alnum:]', '_'],
    ['tr', '-s', '\\0'],
    ['tr', '-d', '[:space:]'],
    ['tr', '-cd', '[:digit:]'],
    ['tr', '-ds', '[:lower:]', '[:upper:]'],
    ['tr', 'ä', 'A'],
    ['cut', '-d,', '-f2,4-'],
    ['cut', '-c1,3-4'],
    ['cut', '-d', '', '-sf1-2'],
  ] as const) {
    it([cmd, ...args].join(' '), async () => {
      const input = Buffer.concat([
        Buffer.from('ä,,é,foo\nABC\0\0\t\nAfxA123a\n'),
        Buffer.from([255, 128, 0, 44, 1]),
      ]);
      const expected = spawnSync(gnu(cmd), args, { input, env: { LC_ALL: 'C.UTF-8' } });
      expect(expected.status).toBe(0);
      const { shell } = guest();
      let offset = 0;
      const output: Uint8Array[] = [];
      const result = await shell.run([cmd, ...args.map((a) => `'${a}'`)].join(' '), {
        stdin: {
          read: async () => (offset === input.length ? null : input.subarray(offset, ++offset)),
        },
        onOutput: (data, stream) => {
          if (stream === 'stdout') output.push(data);
        },
      });
      expect(result.exitCode, result.stderr).toBe(0);
      expect(Buffer.concat(output)).toEqual(expected.stdout);
    });
  }
});
it('no set -e: temp creation keeps a root sentinel untouched', async () => {
  const { shell, fs } = guest();
  fs.writeFileSync('/x', Buffer.from('before'));
  const result = await shell.run('tmp=$(mktemp -d); echo after > "$tmp/x"; cat "$tmp/x"; cat /x');
  expect(result).toMatchObject({ stdout: 'after\nbefore', exitCode: 0, stderr: '' });
});
it('reports the guest epoch and parallelism', async () => {
  const { shell } = guest();
  const before = Math.floor(Date.now() / 1000);
  const result = await shell.run('date +%s; nproc');
  const [epoch, count] = result.stdout.split('\n').map(Number);
  expect(epoch).toBeGreaterThanOrEqual(before);
  expect(epoch).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
  expect(count).toBe(Math.min(navigator.hardwareConcurrency, 4));
});

it.runIf(live)('date uses the same instant and zone throughout the format', async () => {
  const { shell } = guest();
  const format = '%F %T %z %a %b %e %Y %H-%M-%S %A %B %I %p %D %R %j %w %u %%';
  for (const utc of [true, false]) {
    const result = await shell.run(`date ${utc ? '-u ' : ''}'+%s ${format}'`);
    const epoch = result.stdout.split(' ')[0]!;
    const expected = spawnSync(
      gnu('date'),
      [...(utc ? ['-u'] : []), '-d', `@${epoch}`, `+%s ${format}`],
      { env: { LC_ALL: 'C', TZ: process.env.TZ }, encoding: 'utf8' },
    );
    expect(expected.status).toBe(0);
    expect(result).toMatchObject({ exitCode: 0, stdout: expected.stdout, stderr: '' });
  }
});

describe.runIf(live)('GNU operand and file diagnostics', () => {
  for (const LC_ALL of ['C', 'C.UTF-8']) {
    it.each([
      'mktemp -d d/XX',
      'mktemp -p missing file.XXX',
      'mktemp "x\'y’"',
      "tr 'a'",
      "tr -d a 'b\\c'",
      'tr z-a x',
      "cut -f1 'missing file'",
      'cut -fX',
      'date +a +b',
      'nproc extra',
      "ln -s source 'missing dir/target'",
    ])(`${LC_ALL} %s`, async (line) => {
      const dir = mkdtempSync(join(tmpdir(), 'quoting-'));
      try {
        const expected = spawnSync('/bin/bash', ['-c', `${commands}\n${line}`], {
          cwd: dir,
          env: { LC_ALL, PATH: '/usr/bin:/bin' },
          encoding: 'utf8',
        });
        expect(expected.status).toBe(1);
        const { shell } = guest(dir, LC_ALL);
        expect(await shell.run(line)).toMatchObject({
          exitCode: 1,
          stdout: '',
          stderr: expected.stderr,
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});
