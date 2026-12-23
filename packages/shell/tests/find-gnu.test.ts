/**
 * `find` against GNU findutils 4.10 in `C.UTF-8`: every argument list's recorded status, stdout,
 * stderr and removed paths (`fixtures/find/linux.json`, `capture.mjs`).
 */
import { readFileSync } from 'node:fs';
import type { VfsMutationIntent } from '@riftydev/vfs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it, vi } from 'vitest';
import { Shell, type ShellOptions } from '../src/index.ts';

type Row = readonly [readonly string[], number, string, string, (readonly string[])?];
const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/find/linux.json', import.meta.url), 'utf8'),
) as {
  readonly files: Readonly<Record<string, readonly [text: string, age: number, mode?: number]>>;
  readonly directories: Readonly<Record<string, number>>;
  readonly links: Readonly<Record<string, string>>;
  readonly rows: readonly Row[];
};

function tree(): MemoryFsSync {
  const fs = new MemoryFsSync();
  const now = Date.now();
  for (const [name, [text, age, mode]] of Object.entries(fixture.files)) {
    const path = `/t/${name}`;
    fs.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
    fs.writeFileSync(path, new TextEncoder().encode(text));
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
  for (const [args, status, stdout, stderr, gone = []] of fixture.rows) {
    it(JSON.stringify(args), async () => {
      const { fs, sh } = shell();
      const before = paths(fs);
      const got = await sh.run(`find ${quoted(args)}`);
      const left = new Set(paths(fs));
      expect({
        status: got.exitCode,
        stdout: listed(got.stdout, args),
        stderr: lines(got.stderr),
        gone: before.filter((path) => !left.has(path)).sort(),
      }).toEqual({ status, stdout, stderr, gone });
    });
  }
});

type Kind = 'f' | 'd' | 'e' | 'l' | 'n';
const { MAKE, replace } = (await import(
  new URL('../fixtures/find/replaced.mjs', import.meta.url).href
)) as {
  readonly MAKE: Readonly<Record<Kind, (on: MemoryFsSync, path: string) => void>>;
  readonly replace: (on: MemoryFsSync, root: string, visited: string, became: Kind) => string;
};

describe('an entry its own -exec replaced is taken for what GNU takes it (replaced.mjs)', () => {
  const rows = JSON.parse(
    readFileSync(new URL('../fixtures/find/replaced.json', import.meta.url), 'utf8'),
  ) as ReadonlyArray<readonly [was: Kind, became: Kind, rest: string, printed: string[]]>;
  for (const [was, became, rest, printed] of rows) {
    it(`${was} → ${became}: ${rest}`, async () => {
      const fs = new MemoryFsSync();
      fs.mkdirSync('/t/d', { recursive: true });
      fs.mkdirSync('/t/to', {});
      for (const name of ['p', 'q']) MAKE[was](fs, `/t/d/${name}`);
      fs.writeFileSync('/t/tool', new TextEncoder().encode('#!/usr/bin/env node\n'));
      fs.chmodSync('/t/tool', 0o755);
      let other = '';
      const execBin = async () => {
        other ||= replace(fs, '/t', 'd/p', became);
        return 0;
      };
      const { stdout, stderr } = await new Shell({ cwd: '/t', fileSystem: fs, execBin }).run(
        `find d -mindepth 1 -exec ./tool {} \\; ${rest}`,
      );
      expect(
        [...stdout.split('\n'), ...stderr.split('\n')]
          .filter((line) => line.includes('d/q'))
          .map((line) => line.replaceAll('d/q', 'OTHER')),
      ).toEqual(printed);
      expect(other).toBe('d/q');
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
    ["d -exec test -f '{}' ';'", 'shell.builtin'],
    ["d -exec [ -f '{}' ] ';'", 'shell.builtin'],
    ["d -exec /usr/bin/test -f '{}' ';'", 'shell.builtin'],
    // An action that may change files stands alone: what it does to the rest of the line is GNU's.
    [
      "d -name a -exec rm -rf {}.b ';' -exec mv {} {}.b ';' -o -type d -exec rm -rf {} ';'",
      'shell.find.-exec',
    ],
    ["d -type d -exec rm -f {}/c.ts ';' -mtime -1 -exec rm -rf {} ';'", 'shell.find.-exec'],
    ["d -exec cp {} x ';' -exec echo ';'", 'shell.find.-exec'],
    ["d -exec grep -q x {} ';' -exec rm {} ';'", 'shell.find.-exec'],
    ["d -exec echo ';' -exec /bin/rm {} +", 'shell.find.-exec'],
    ["d -exec echo ';' -exec {} ';'", 'shell.find.-exec'],
    ["d -exec echo ';' -exec ./echo ';'", 'shell.find.-exec'],
    ["d -exec touch {} ';' -delete", 'shell.find.-exec'],
    ["d -delete -exec echo {} ';'", 'shell.find.-delete'],
    ['d -name a -delete -o -name b -delete', 'shell.find.-delete'],
    // glibc in `C.UTF-8` takes nothing for it.
    ...['[а-я]', '[a-я]', '[!é-z]', '[\\а-\\я]', '[[.а.]-[.я.]]', '[a-[=я=]]'].flatMap((range) =>
      ['-name', '-iname', '-path', '-iwholename'].map(
        (test) => [`d ${test} '*${range}*' -delete`, 'shell.find.-delete'] as const,
      ),
    ),
    ["d -name '[а-я]' -exec rm {} ';'", 'shell.find.-exec'],
  ];
  it('a program the host does not allow', async () => {
    const assertCommand = (name: string) => {
      if (name === 'rm') throw new Error('rm is not allowed');
    };
    const { fs, sh } = shell({ assertCommand });
    const before = paths(fs);
    const got = await sh.run("find d -print , -exec rm {} ';'").catch(() => undefined);
    expect(got?.stdout ?? '').toBe('');
    expect(paths(fs)).toEqual(before);
  });

  it('the host is asked for the file `-exec {}` runs', async () => {
    const asked: string[] = [];
    const { sh } = shell({ assertCommand: (name) => void asked.push(name) });
    for (const end of ["';'", '+']) await sh.run(`find d/a.ts -exec {} ${end}`);
    expect(asked).toEqual(['find', 'd/a.ts', 'find', 'd/a.ts']);
  });

  for (const [words, feature] of REFUSED) {
    it(words, async () => {
      const { fs, sh } = shell();
      const before = paths(fs);
      // `-print` (and `-delete`, where the line has no action) would run first.
      const first =
        words.includes("';'") || words.includes('-delete') ? '-print' : '-print -delete';
      const got = await sh.run(`find ${words.replace(/^d /, `d ${first} `)}`);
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

it('-delete asks the host for each path, in order', async () => {
  const asked: VfsMutationIntent[] = [];
  const { fs, sh } = shell({
    mutationGuard: (intents, apply) => {
      asked.push(...intents);
      return apply();
    },
  });
  expect(await sh.run('find d/s -delete')).toMatchObject({ exitCode: 0, stderr: '' });
  expect(asked).toEqual(
    ['c.ts', 't/[x]', 't/é.ts', 't', ''].map((name) => ({
      kind: 'rm',
      path: `/t/d/s/${name}`.replace(/\/$/, ''),
    })),
  );
  expect(fs.existsSync('/t/d/s')).toBe(false);
});

it('-delete through a link asks the host for the file itself', async () => {
  const asked: VfsMutationIntent[] = [];
  const mutationGuard: ShellOptions['mutationGuard'] = (intents, apply) => {
    asked.push(...intents);
    return apply();
  };
  for (const line of ['find d/ld/ -name c.ts -delete', 'find d/ld/c.ts -delete']) {
    asked.length = 0;
    const { sh } = shell({ mutationGuard });
    expect(await sh.run(line)).toMatchObject({ exitCode: 0, stderr: '' });
    expect(asked).toEqual([{ kind: 'rm', path: '/t/d/s/c.ts' }]);
  }
});

describe('programs of -exec', () => {
  it('a file gets its path, the environment, the cwd and the terminal', async () => {
    const seen: unknown[] = [];
    const { fs, sh } = shell({
      env: { PATH: '/t/bin:/usr/bin', A: '1' },
      execBin: async (entry, args, ctx) => {
        seen.push([entry, args, ctx.cwd, ctx.env.A]);
        return args.includes('d/a.ts') ? 0 : 3;
      },
    });
    fs.mkdirSync('/t/bin', {});
    fs.writeFileSync('/t/bin/tool', new TextEncoder().encode('#!/usr/bin/env node\n'));
    fs.chmodSync('/t/bin/tool', 0o755);
    const got = await sh.run("find d -name '*.ts' -exec tool -x {} \\; -print");
    expect(got).toMatchObject({ exitCode: 0, stdout: 'd/a.ts\n', stderr: '' });
    expect(seen).toEqual(
      ['d/a.ts', 'd/s/c.ts', 'd/s/t/é.ts'].map((path) => ['/t/bin/tool', ['-x', path], '/t', '1']),
    );
  });

  it('one ended by a signal', async () => {
    const { fs, sh } = shell({ execBin: async () => ({ code: null, signal: 'SIGTERM' }) });
    fs.writeFileSync('/t/tool', new TextEncoder().encode('#!/usr/bin/env node\n'));
    fs.chmodSync('/t/tool', 0o755);
    const stderr = "find: './tool' terminated by signal 15\n";
    expect(await sh.run('find extra -exec ./tool \\; -print')).toMatchObject({
      exitCode: 0,
      stdout: '',
      stderr,
    });
    expect(await sh.run('find extra -exec ./tool {} +')).toMatchObject({ exitCode: 1, stderr });
  });

  it('+ gives one run every path as its own argument', async () => {
    const seen: unknown[] = [];
    const { fs, sh } = shell({
      execBin: async (_entry, args) => {
        seen.push(args);
        return 0;
      },
    });
    fs.writeFileSync('/t/tool', new TextEncoder().encode('#!/usr/bin/env node\n'));
    fs.chmodSync('/t/tool', 0o755);
    await sh.run("find d -name '?*[ g]*' -type f -exec ./tool -x {} +");
    expect(seen).toEqual([['-x', 'd/.git/config', 'd/big', 'd/w x']]);
  });

  it('a directory it replaced by a link is not entered', async () => {
    const { fs, sh } = shell({
      execBin: async () => {
        fs.rmSync('/t/d/void', { recursive: true });
        fs.symlinkSync('s', '/t/d/void');
        return 0;
      },
    });
    fs.writeFileSync('/t/tool', new TextEncoder().encode('#!/usr/bin/env node\n'));
    fs.chmodSync('/t/tool', 0o755);
    expect(await sh.run('find d/void -exec ./tool \\; -print')).toMatchObject({
      exitCode: 1,
      stdout: 'd/void\n',
      stderr: "find: 'd/void': Not a directory\n",
    });
  });

  describe('a cancelled run stops there', () => {
    const LINES = [
      "find d -exec ./tool ';'",
      "find d -exec ./tool ';' , -print",
      "find d -exec ./tool ';' -o -print",
      "find d ! -exec ./tool ';' -print",
      "find d extra -maxdepth 0 -exec ./tool ';'",
    ];
    for (const line of LINES) {
      it(line, async () => {
        const stop = new AbortController();
        let runs = 0;
        const { fs, sh } = shell({
          execBin: async () => {
            runs++;
            stop.abort();
            return { code: null, signal: 'SIGINT' };
          },
        });
        fs.writeFileSync('/t/tool', new TextEncoder().encode('#!/usr/bin/env node\n'));
        fs.chmodSync('/t/tool', 0o755);
        const before = paths(fs);
        // As the terminal runs a line: until the command itself has ended.
        const got = await sh.run(line, { signal: stop.signal, awaitAbortSettlement: true });
        expect(got).toMatchObject({ exitCode: 130, stdout: '' });
        expect(paths(fs)).toEqual(before);
        expect(runs).toBe(1);
      });
    }

    it('in the middle of a deletion', async () => {
      const stop = new AbortController();
      const mutationGuard: ShellOptions['mutationGuard'] = async (_intents, apply) => {
        const done = await apply();
        stop.abort();
        return done;
      };
      const { fs, sh } = shell({ mutationGuard });
      const got = await sh.run('find d/a.ts d/big -delete -print', {
        signal: stop.signal,
        awaitAbortSettlement: true,
      });
      expect(got).toMatchObject({ exitCode: 130, stdout: '' });
      expect([fs.existsSync('/t/d/a.ts'), fs.existsSync('/t/d/big')]).toEqual([false, true]);
    });

    it('while the walk itself never waits', async () => {
      let clock = Date.now();
      vi.spyOn(Date, 'now').mockImplementation(() => {
        clock += 20;
        return clock;
      });
      const stop = new AbortController();
      setTimeout(() => stop.abort());
      const { fs, sh } = shell();
      const before = paths(fs);
      const got = await sh.run('find d -name "w*" -delete', {
        signal: stop.signal,
        awaitAbortSettlement: true,
      });
      vi.restoreAllMocks();
      expect(got.exitCode).toBe(130);
      expect(paths(fs)).toEqual(before);
    });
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
    ['find d -name node_modules -prune -exec rm -rf {} + ; find d -name "*.js"', 'd/b.js\n'],
    [
      'find . -name node_modules -type d -prune -exec rm -rf {} + ; find . -name "*.js"',
      './d/b.js\n',
    ],
    ['find . -name "*.js" -print -delete', './d/b.js\n./d/node_modules/m/i.js\n'],
    ['find d \\( -name "*.js" -o -name big \\) -size +1k | wc -l', '2\n'],
  ];
  for (const [line, stdout] of LINES) {
    it(line, async () => {
      expect(await shell().sh.run(line)).toMatchObject({ exitCode: 0, stdout, stderr: '' });
    });
  }
});
