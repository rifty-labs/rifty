/**
 * `find` against GNU findutils 4.10 in `C.UTF-8`: every argument list's recorded status, stdout and
 * stderr (`fixtures/find/linux.json`, `capture.mjs`). No line changes a file.
 */
import { readFileSync } from 'node:fs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it, vi } from 'vitest';
import { Shell, type ShellOptions } from '../src/index.ts';

type Row = readonly [readonly string[], number, string, string];
const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/find/linux.json', import.meta.url), 'utf8'),
) as {
  readonly files: Readonly<Record<string, readonly [text: string, age: number, mode?: number]>>;
  readonly directories: Readonly<Record<string, number>>;
  readonly links: Readonly<Record<string, string>>;
  readonly rows: readonly Row[];
};

const enc = new TextEncoder();

function tree(): MemoryFsSync {
  const fs = new MemoryFsSync();
  const now = Date.now();
  for (const [name, [text, age, mode]] of Object.entries(fixture.files)) {
    const path = `/t/${name}`;
    fs.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
    fs.writeFileSync(path, enc.encode(text));
    fs.chmodSync(path, mode ?? 0o644);
    fs.utimes(path, now - age, now - age);
  }
  for (const name of Object.keys(fixture.directories))
    fs.mkdirSync(`/t/${name}`, { recursive: true });
  for (const [name, target] of Object.entries(fixture.links)) fs.symlinkSync(target, `/t/${name}`);
  for (const [name, age] of Object.entries(fixture.directories))
    fs.utimes(`/t/${name}`, now - age, now - age);
  return fs;
}

function paths(fs: MemoryFsSync, dir = '/t'): string[] {
  return fs.readdirSync(dir).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    return entry.isDirectory ? [path.slice(3), ...paths(fs, path)] : [path.slice(3)];
  });
}

const quoted = (args: readonly string[]) => args.map((word) => `'${word}'`).join(' ');
// As capture.mjs sorts them.
const lines = (text: string) =>
  text
    .split(/(?<=[\n\0])/)
    .sort()
    .join('');
const listed = (text: string, args: readonly string[]) =>
  args.at(-1) === '+' ? text.split(/[ \n]/).sort().join(' ') : lines(text);

function shell(more: Partial<ShellOptions> = {}) {
  const fs = tree();
  return { fs, sh: new Shell({ cwd: '/t', fileSystem: fs, execBin: async () => 0, ...more }) };
}

describe('find against the recorded GNU rows', () => {
  for (const [args, status, stdout, stderr] of fixture.rows) {
    it(JSON.stringify(args), async () => {
      const { fs, sh } = shell();
      const before = paths(fs);
      const got = await sh.run(`find ${quoted(args)}`);
      expect({
        status: got.exitCode,
        stdout: listed(got.stdout, args),
        stderr: lines(got.stderr),
      }).toEqual({ status, stdout, stderr });
      expect(paths(fs)).toEqual(before);
    });
  }
});

describe('what find leaves out is refused by name before any effect', () => {
  const REFUSED: ReadonlyArray<readonly [string, string]> = [
    ['-L d', 'shell.find.-L'],
    ['-H d', 'shell.find.-H'],
    ['-O3 d', 'shell.find.-O'],
    ['-D tree d', 'shell.find.-D'],
    ["d -regex '.*'", 'shell.find.-regex'],
    ['d -perm 644', 'shell.find.-perm'],
    ["d -printf '%p'", 'shell.find.-printf'],
    ['d -ls', 'shell.find.-ls'],
    ["d -execdir echo '{}' ';'", 'shell.find.-execdir'],
    ["d -ok echo ';'", 'shell.find.-ok'],
    ['d -fprint out', 'shell.find.-fprint'],
    ['d -xdev', 'shell.find.-xdev'],
    ['d -newermt 2026-01-01', 'shell.find.-newermt'],
    ['d -user root', 'shell.find.-user'],
    ['d -type D', 'shell.find.-type D'],
    ['d -name a.ts -delete', 'shell.find.-delete'],
    ['d -type f,l -print -delete', 'shell.find.-delete'],
    // Everything but rifty's own readers, and every way to another program behind one.
    ...[
      'rm {}',
      'rm -rf {}',
      '/bin/rm {}',
      '/usr/bin/rm {}',
      'mv {} x',
      'cp {} x',
      'touch {}',
      "sh -c 'cat {}'",
      'bash -c true',
      'node -e 1',
      'npx prettier {}',
      'git rm {}',
      'sed -n 1p {}',
      'sed -i s/a/b/ {}',
      'xargs rm',
      'tee {}',
      'env cat {}',
      'env -i rm {}',
      '/usr/bin/env cat {}',
      'find {}',
      'test -f {}',
      '[ -f {} ]',
      'cd {}',
      'nope {}',
      '{}',
      '{} x',
      "''",
      'cat{}',
      // A file, though its name is a reader's.
      './cat {}',
      'own/cat {}',
      '/t/own/cat {}',
      '/usr/local/bin/cat {}',
      '../bin/rm {}',
      '/bin/../t/own/cat {}',
    ].flatMap((words) => [
      [`d -exec ${words} ';'`, 'shell.find.-exec'] as const,
      ...(words.endsWith(' {}') && !words.includes("'")
        ? [[`d -exec ${words} +`, 'shell.find.-exec'] as const]
        : []),
    ]),
    ["d -exec cat {} ';' -exec rm {} ';'", 'shell.find.-exec'],
    ["d -name nope -exec rm {} ';'", 'shell.find.-exec'],
    ["d -name a.ts -o ! -exec rm {} ';'", 'shell.find.-exec'],
  ];
  it('a program the host does not allow', async () => {
    const assertCommand = (name: string) => {
      if (name === 'cat') throw new Error('cat is not allowed');
    };
    const { fs, sh } = shell({ assertCommand });
    const before = paths(fs);
    const got = await sh.run("find d -print , -exec cat {} ';'").catch(() => undefined);
    expect(got?.stdout ?? '').toBe('');
    expect(paths(fs)).toEqual(before);
  });

  it('the host is asked for each run', async () => {
    const asked: string[] = [];
    const { sh } = shell({
      assertCommand: (name, args) => void asked.push([name, ...args].join(' ')),
    });
    await sh.run("find d -name '*.ts' -exec cat {} ';'");
    expect(asked.slice(1)).toEqual(['cat {}', 'cat d/a.ts', 'cat d/s/c.ts', 'cat d/s/t/é.ts']);
  });

  /** A file, or a link to one, that `PATH` has before rifty's own `cat`. */
  const FIRST: Readonly<Record<string, (fs: MemoryFsSync, path: string) => void>> = {
    'a script': (fs, path) => fs.writeFileSync(path, enc.encode('#!/usr/bin/env node\n')),
    'a link to rm': (fs, path) => fs.symlinkSync('/bin/rm', path),
    'a directory': (fs, path) => fs.mkdirSync(path, {}),
  };
  for (const [what, put] of Object.entries(FIRST))
    for (const [dir, PATH] of [
      ['own', '/t/own:/bin'],
      ['own', 'own:/bin'],
      ['', ':/bin'],
    ] as const)
      it(`${what} named cat, PATH=${PATH}`, async () => {
        const execBin = vi.fn(async () => 0);
        const { fs, sh } = shell({ env: { PATH }, execBin });
        fs.mkdirSync('/t/own', {});
        put(fs, `/t/${dir}${dir && '/'}cat`);
        const before = paths(fs);
        const got = await sh.run("find d -print -exec cat {} ';'");
        expect(got).toMatchObject({ stdout: '' });
        expect(got.exitCode).not.toBe(0);
        expect(got.stderr).toContain('find -exec cat');
        expect(execBin).not.toHaveBeenCalled();
        expect(paths(fs)).toEqual(before);
      });

  it("a host's program under a reader's name", async () => {
    const own = vi.fn(async () => 0);
    const { sh } = shell();
    sh.registerCommand('cat', own);
    for (const name of ['cat', '/bin/cat'])
      expect((await sh.run(`find d -exec ${name} {} ';'`)).stderr).toContain('shell.find.-exec');
    expect(own).not.toHaveBeenCalled();
  });

  it('says what runs and how to go on', async () => {
    const { sh } = shell();
    expect((await sh.run("find d -exec rm {} ';'")).stderr).toMatch(/grep, head, ls.*-print/u);
    expect((await sh.run('find d -delete')).stderr).toContain('-print');
  });

  for (const [words, feature] of REFUSED) {
    it(words, async () => {
      const { fs, sh } = shell();
      const before = paths(fs);
      const got = await sh.run(`find ${words.replace(/^d /, 'd -print ')}`);
      expect(got.exitCode).not.toBe(0);
      expect(got.stdout).toBe('');
      expect(got.stderr).toContain(feature);
      expect(paths(fs)).toEqual(before);
    });
  }
});

// By hand from GNU: a recorded row cannot hold an age to the millisecond.
it('-mtime -1 takes a second more than a day', async () => {
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const { fs, sh } = shell();
  for (const [name, age] of Object.entries({ in: 86_400_999, out: 86_401_000 })) {
    fs.writeFileSync(`/t/d/void/${name}`, new Uint8Array(1));
    fs.utimes(`/t/d/void/${name}`, now - age, now - age);
  }
  const got = await sh.run('find d/void -type f -mtime -1');
  vi.restoreAllMocks();
  expect(got.stdout).toBe('d/void/in\n');
});

it('files come sorted by name, each before what is in it', async () => {
  const { stdout } = await shell().sh.run('find d -maxdepth 2 -not -name ".git*"');
  expect(stdout.split('\n')).toEqual(
    'd|d/.git/config|d/B.JS|d/a.ts|d/b.js|d/big|d/dang|d/l|d/ld|d/node_modules|d/node_modules/m|d/s|d/s/c.ts|d/s/t|d/void|d/w x|'.split(
      '|',
    ),
  );
});

it('`+` gives one run every path as its own argument', async () => {
  const { sh } = shell();
  expect((await sh.run("find d -name '?*[ g]*' -type f -exec ls {} +")).stdout).toBe(
    'd/.git/config\nd/big\nd/w x\n',
  );
});

describe('a cancelled run stops there', () => {
  const LINES = [
    "find d -exec cat {} ';'",
    "find d -exec cat {} ';' , -print",
    "find d -exec cat {} ';' -o -print",
    "find d ! -exec cat {} ';' -print",
    "find d extra -maxdepth 0 -exec cat {} ';'",
  ];
  for (const line of LINES) {
    it(line, async () => {
      const stop = new AbortController();
      let runs = 0;
      const { sh } = shell({
        assertCommand: (_name, args) => {
          if (args[0] !== 'd') return;
          runs++;
          stop.abort();
        },
      });
      // As the terminal runs a line: until the command itself has ended.
      const got = await sh.run(line, { signal: stop.signal, awaitAbortSettlement: true });
      expect(got).toMatchObject({ exitCode: 130, stdout: '' });
      expect(runs).toBe(1);
    });
  }

  it('while the walk itself never waits', async () => {
    let clock = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => {
      clock += 20;
      return clock;
    });
    const stop = new AbortController();
    setTimeout(() => stop.abort());
    const got = await shell().sh.run('find d -name "w*"', {
      signal: stop.signal,
      awaitAbortSettlement: true,
    });
    vi.restoreAllMocks();
    expect(got.exitCode).toBe(130);
    expect(got.stdout).toBe('');
  });
});

describe('typed lines', () => {
  const LINES: ReadonlyArray<readonly [string, string]> = [
    [
      'find . -type f -name "*.ts" -not -path "*/node_modules/*" | head -2',
      './d/a.ts\n./d/s/c.ts\n',
    ],
    ['find d -type f -exec grep -l import {} \\;', 'd/a.ts\n'],
    ['find d -name "*.ts" -exec grep -n "import" {} +', 'd/a.ts:1:import x\n'],
    [
      'find . -name "*.ts" -exec grep -q import {} \\; -exec head -c 6 {} \\; -print',
      'import./d/a.ts\n',
    ],
    [
      'find d -name "*.ts" -exec /usr/bin/wc -c {} +',
      ' 9 d/a.ts\n 1 d/s/c.ts\n 1 d/s/t/é.ts\n11 total\n',
    ],
    ['find d \\( -name "*.js" -o -name big \\) -size +1k | wc -l', '2\n'],
  ];
  for (const [line, stdout] of LINES) {
    it(line, async () => {
      expect(await shell().sh.run(line)).toMatchObject({ exitCode: 0, stdout, stderr: '' });
    });
  }
});
