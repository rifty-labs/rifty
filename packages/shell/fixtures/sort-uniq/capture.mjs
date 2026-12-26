// Linux, GNU coreutils 9.7. From this directory: node capture.mjs && pnpm exec biome format --write linux.json
import { spawnSync } from 'node:child_process';
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const files = {
  'notes.txt': 'one\nfoo two\nthree\nfoobar\na.b(c)\nfoo two\nlast\n',
  'src/a.ts': 'export const foo = 1;\nfunction bar() {}\n',
  'src/b.ts': 'export const baz = 2;\nimport { foo } from "./a";\n',
  'src/sub/c.tsx': 'export default function C() { return foo; }\n',
  '.env': '',
  Makefile: '',
  'README.md': '',
  'colon.txt': '',
  'cols.txt': '',
  'kv.txt': '',
  'package.json': '',
  'run.sh': '',
};
const lines = [
  "printf 'b\\na\\na\\n' | sort | uniq -c",
  'grep -rn "foo" src | sort',
  'sort notes.txt | uniq -c | sort -rn | head -3',
  'find src -type f | sort',
  'printf "a\\na\\nb\\n" | uniq',
  "find . -maxdepth 1 -type f | sed 's#^./##' | sort",
  'grep -rn foo src | sort -u',
  'sort < notes.txt | uniq -d',
];
const inputs = {
  numbers: [
    '10 z',
    '2',
    '010.00 a',
    '10.01',
    '10',
    '-.50',
    '-0.5b',
    '-100',
    '  \t-2',
    '+4',
    '0',
    '-.000',
    'word',
    '3e2',
    '  .1',
    '.10x',
    '-0.0000000000000000000001',
    '9007199254740993',
    '9007199254740992',
    '0009007199254740994',
    '1.0000000000000000002',
    '1.0000000000000000001',
    '1.1',
    '1.100',
    '1.10',
  ].join('\n'),
  raw: '\xff\n\xfe\n\xff\n\xff\n\n\nb\0z\nb\0a\nb\n\xef\xbb\xbf\n\r\n\xf0\x90\x80\x80\n\xee\x80\x80\n\xc3',
  groups: '\n\na\na\nb\nc\nc\nc\na\nb\nb',
  nul: 'b\nz\0\0a\0a\0b\nz\0a',
  'nul-numbers': '10\0\n7\0 5\0\r4\0\t\n3\0-\n2\x000\0\n-1',
  '-x': 'z\nz\na',
  empty: '',
};
// Missing files: how each name is quoted.
const names = ["André's", "путь'файл", "O’Brien's notes", "it's", "日'本$", "é'\n", 'a\u0378'];
const cases = {
  sort: [
    ...['', '-n', '-nr', '-nu', '-rnu', '-ns', '-rsn', '-r', '-u', '-ru'].map((x) => [
      x,
      'numbers',
    ]),
    ['--numeric-sort --reverse --unique', 'numbers'],
    ['--stable -n', 'numbers'],
    ['--zero-terminated -u', 'nul'],
    ['-rz', 'nul'],
    ['-zn', 'nul-numbers'],
    ['-znu', 'nul-numbers'],
    ['-n', 'raw'],
    ['-u', 'raw'],
    ['numbers -n - groups -'],
    ['-u -- -x'],
    ['raw empty -x'],
    ['-rn numbers numbers -u'],
    ['-Q'],
    ['--r'],
    ['--unknown'],
    ['--numeric-sort=x'],
    ['-k'],
    ['- missing'],
    ['. missing'],
  ],
  uniq: [
    ...['', '-c', '-cd', '-du', '-u', '-dc', '-cu', '-d', '--count --repeated'].map((x) => [
      x,
      'groups',
    ]),
    ['-zc', 'nul'],
    ['--unique --zero-terminated', 'nul'],
    ['-c', 'raw'],
    ['-c - -'],
    ['groups -c'],
    ['-- -x'],
    ['-Q'],
    ['--c'],
    ['--unknown'],
    ['--count=x'],
    ['-f'],
    ['a b c'],
  ],
};
function record() {
  const rows = [];
  for (const [cmd, forms] of Object.entries(cases)) {
    const tool = `/usr/bin/gnu${cmd}`;
    for (const locale of ['C', 'C.UTF-8']) {
      for (const [form, stdin = 'raw'] of [
        ...forms,
        ...['.', 'raw/', 'missing', 'empty', 'raw', 'Δ', 'répertoire', 'é:Z'].map((x) => [x]),
        ['', 'empty'],
        ['', 'groups'],
        ...names.map((x) => [[x]]),
      ]) {
        const args = typeof form !== 'string' ? form : form ? form.split(' ') : [];
        const fd = openSync(join(cwd, stdin), 'r');
        const result = spawnSync(tool, args, {
          argv0: cmd,
          cwd,
          env: { LC_ALL: locale },
          stdio: [fd, 'pipe', 'pipe'],
        });
        closeSync(fd);
        if (result.error || result.signal) throw result.error ?? new Error(result.signal);
        rows.push([
          cmd,
          locale,
          args,
          stdin,
          result.status,
          result.stdout.toString('latin1'),
          result.stderr.toString(),
        ]);
      }
    }
  }
  return rows;
}

const top = mkdtempSync(join(tmpdir(), 'sort-uniq-'));
const cwd = join(top, 'p');
try {
  mkdirSync(join(cwd, 'src/sub'), { recursive: true });
  for (const [name, body] of Object.entries(files)) writeFileSync(join(cwd, name), body);
  for (const name of ['sort', 'uniq', 'head', 'grep', 'find', 'sed']) {
    symlinkSync(
      `/usr/bin/${['sort', 'uniq', 'head'].includes(name) ? 'gnu' : ''}${name}`,
      join(top, name),
    );
  }
  const pipelines = lines.map((line) => {
    const r = spawnSync('/usr/bin/bash', ['-c', line], {
      cwd,
      env: { PATH: top, LC_ALL: 'C' },
      encoding: 'utf8',
    });
    if (r.error || r.stderr || r.status !== 0) throw r.error ?? new Error(r.stderr);
    return [line, r.stdout];
  });
  for (const [name, data] of Object.entries(inputs))
    writeFileSync(join(cwd, name), Buffer.from(data, 'latin1'));
  const rows = record();
  writeFileSync(
    new URL('linux.json', import.meta.url),
    `${JSON.stringify({ files, pipelines, inputs, rows }, null, 2)}\n`,
  );
} finally {
  rmSync(top, { recursive: true, force: true });
}
