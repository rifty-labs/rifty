/**
 * A PATH hit whose `#!` interpreter does not start (B39), against GNU bash 5.3.9 and dash, recorded
 * (`fixtures/bash/bash-path-interpreter-5.3.9.json`, `_bash-program-oracle.ts`; capture:
 * `fixtures/bash/capture-bash-path-interpreter.sh`): bash stops at it (126 `bad interpreter`), dash's
 * execvp goes on to the next `pick`; naming it (`command -v`, `which`) is the first hit to both.
 * Bash 5.2 words and numbers that stop otherwise (`cannot execute: required file not found`, 127).
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { NotImplementedError } from '@riftydev/io';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { type ChildCommandFound, createShellChildCommands } from '../src/child-commands.ts';
import type { ChildCommandIo, ChildCommandStdio } from '../src/exec-commands.ts';
import { Shell, type ShellOptions } from '../src/index.ts';
import { recordedAnswers } from './_bash-program-oracle.ts';
import { shProcess } from './_sh-handoff.ts';

/** Paths under `/work`: rifty's directory; the host's is a fresh one, `/work` in its answers. */
type Files = Record<string, readonly [text: string, mode: number] | { readonly link: string }>;
interface Result {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly status?: number | null;
  readonly error?: string;
  /** A typed line rifty refuses before it runs. */
  readonly refusal?: string;
}

const recorded = recordedAnswers<Result>(
  new URL('../fixtures/bash/bash-path-interpreter-5.3.9.json', import.meta.url),
);
// The recording's env is GNU's (CI's); another (uutils) words its miss otherwise.
const GNU_ENV = spawnSync('/usr/bin/env', ['--version'], { encoding: 'utf8' }).stdout.includes(
  'GNU coreutils',
);

/** The first `pick` on PATH, by what keeps its interpreter from starting. */
const FIRST: Record<string, string> = {
  crlf: '#!/bin/bash\r\necho FIRST\n',
  absent: '#!/usr/bin/no-such-interp\necho FIRST\n',
  empty: '#!\necho FIRST\n',
  directory: '#!/work/idir\necho FIRST\n',
  'not-executable': '#!/work/noexec-interp\necho FIRST\n',
  'env-missing': '#!/usr/bin/env no-such-prog\necho FIRST\n',
};
const LINES = [
  'pick',
  'command pick',
  'command -v pick',
  'which pick',
  'type pick',
  'hash pick',
  'exec pick',
  'env pick',
  'echo | xargs pick',
  'pick; echo "after $?"',
];
const SECOND = ['#!/bin/bash\necho SECOND\n', 0o755] as const;
/** Builtins rifty lacks: a named refusal, whatever PATH holds. */
const REFUSED = /^(type|hash) /u;
const ENV_WORDS = (kind: string, line: string) => kind === 'env-missing' || /env|xargs/u.test(line);

function files(kind: string, second: boolean): Files {
  const out: Files = {
    'first/pick': [FIRST[kind]!, 0o755],
    'idir/.keep': ['', 0o644],
    'noexec-interp': ['echo noexec\n', 0o644],
  };
  if (second) out['second/pick'] = SECOND;
  LINES.forEach((line, i) => {
    out[`b${i}.sh`] = [`#!/bin/bash\n${line}\n`, 0o755];
    out[`s${i}.sh`] = [`#!/bin/sh\n${line}\n`, 0o755];
  });
  return out;
}

/** `tree` on this host: `run` answers in a directory of its own, `/work` there. */
function host(tree: Files) {
  let dir: string | undefined;
  const here = (text: string) => text.replaceAll('/work', dir!);
  return {
    run(cwd: string, file: string, args: string[], env: Record<string, string>): Result {
      if (dir === undefined) {
        dir = mkdtempSync(join(tmpdir(), 'rifty-b39-'));
        for (const [each, entry] of Object.entries(tree)) {
          mkdirSync(dirname(join(dir, each)), { recursive: true });
          if ('link' in entry) {
            symlinkSync(here(entry.link), join(dir, each));
            continue;
          }
          writeFileSync(join(dir, each), here(entry[0]));
          chmodSync(join(dir, each), entry[1]);
        }
      }
      const r = spawnSync(here(file), args.map(here), {
        cwd: here(cwd),
        env: Object.fromEntries(Object.entries(env).map(([key, value]) => [key, here(value)])),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const back = (text: string) => text.replaceAll(dir!, '/work');
      return r.error
        ? { error: (r.error as NodeJS.ErrnoException).code }
        : { stdout: back(r.stdout), stderr: back(r.stderr), status: r.status };
    },
    dispose() {
      if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    },
  };
}

function machine(tree: Files, env: Record<string, string>, cwd = '/work') {
  const fs = new MemoryFsSync();
  for (const [file, entry] of Object.entries(tree)) {
    fs.mkdirSync(dirname(join('/work', file)), { recursive: true });
    if ('link' in entry) fs.symlinkSync(entry.link, join('/work', file));
    else fs.writeFileSync(join('/work', file), new TextEncoder().encode(entry[0]), entry[1]);
  }
  const at = { cwd, env, programs: [] };
  const commands = createShellChildCommands({ fileSystem: () => fs });
  // A child process (a sh file, `#!` with no interpreter) starts as found, here.
  const io = (stdio: ChildCommandStdio): ChildCommandIo => ({
    ...stdio,
    programs: [],
    spawn: (_file, _argv, found, its) => start(found, its),
  });
  const start = (found: ChildCommandFound, stdio: ChildCommandStdio) => {
    if (found.kind !== 'program' && found.kind !== 'sh') throw new Error(found.kind);
    return found.run(io(stdio));
  };
  async function child(file: string, args: string[]): Promise<Result> {
    const found = commands.lookup(file, args, at);
    if (found.kind === 'error') return { error: found.code };
    if (found.kind === 'refusal') throw found.error;
    let stdout = '';
    let stderr = '';
    const result = await start(found, {
      ...at,
      stdout: {
        write: (b) => {
          stdout += Buffer.from(b).toString();
        },
      },
      stderr: {
        write: (b) => {
          stderr += Buffer.from(b).toString();
        },
      },
    });
    return { stdout, stderr, status: result.code };
  }
  /** `options`: the shell of an npm script (`shName`), the host's part of npx. */
  async function terminal(
    line: string,
    options: Pick<ShellOptions, 'shName' | 'npxContext'> = {},
  ): Promise<Result> {
    try {
      const shell = new Shell({
        ...options,
        cwd,
        env,
        fileSystem: fs,
        execBin: async () => {
          throw Error('unexpected node');
        },
        // The sh process: rifty's executor on the file, as the Worker runs it.
        execSh: async (zero, args, ctx) => {
          const [code, out, err] = await shProcess(fs, [zero, ...args], ctx);
          ctx.stdout.write(out);
          ctx.stderr.write(err);
          return code ?? 1;
        },
      });
      const r = await shell.run(line);
      return { stdout: r.stdout, stderr: r.stderr, status: r.exitCode };
    } catch (error) {
      if (error instanceof NotImplementedError) return { refusal: error.feature };
      throw error;
    }
  }
  return { child, terminal };
}

/** The refusal, or its report: a sh's line runs up to it. */
function refused(got: Result, label: string, feature = 'shell.builtin'): void {
  if (got.refusal !== undefined) return void expect.soft(got.refusal, label).toBe(feature);
  expect.soft(got, label).toMatchObject({ stdout: '', status: 1 });
  expect.soft(got.stderr, label).toContain(`Not implemented: ${feature}`);
}

/**
 * Declared, pinned on main by path-and-exec-file.test.ts ('env with a missing program…', 'as /bin/sh
 * a PATH search…'): the terminal names a bad interpreter's file as typed, and an absent one is 127
 * to it. Bash: the file found (`first/pick`), 126.
 */
function typedDeclared(kind: string, r: Result): Result {
  const stderr = r.stderr?.replace(/^first\/pick: (?=.*bad interpreter)/gmu, 'pick: ');
  if (kind !== 'absent' || !stderr?.includes('bad interpreter')) return { ...r, stderr };
  const status = r.status === 126 ? 127 : r.status;
  return { ...r, stderr, status, stdout: r.stdout?.replace('after 126', 'after 127') };
}

/** A typed line names no shell (`bash: `) nor `-c`'s line in its diagnostics. */
const typed = (r: Result): Result =>
  r.stderr === undefined ? r : { ...r, stderr: r.stderr.replace(/^bash: (line \d+: )?/gmu, '') };

describe.runIf(process.platform === 'linux')('a PATH hit whose interpreter does not start', () => {
  for (const kind of Object.keys(FIRST))
    for (const second of [true, false])
      it(`first pick: ${kind}; a second pick on PATH: ${second}`, async () => {
        const tree = files(kind, second);
        const live = host(tree);
        try {
          const env = { PATH: 'first:second:/usr/bin:/bin', HOME: '/home/u' };
          const rifty = machine(tree, env);
          const bash = (file: string, args: string[], line: string) =>
            recorded(
              `${kind}|${second}|${[file, ...args].join(' ')}`,
              () => live.run('/work', file, args, env),
              GNU_ENV || !ENV_WORDS(kind, line),
            );
          for (const [i, line] of LINES.entries()) {
            const callers: [string, string[]][] = [
              ['bash', ['-c', line]],
              ['sh', ['-c', line]],
              [`./b${i}.sh`, []],
              ['bash', [`b${i}.sh`]],
              [`./s${i}.sh`, []],
            ];
            for (const [file, args] of callers) {
              const label = [file, ...args].join(' ');
              const got = await rifty.child(file, args);
              if (REFUSED.test(line)) refused(got, label);
              else expect.soft(got, label).toEqual(bash(file, args, line));
            }
            if (line.startsWith('exec ')) continue; // a typed `exec` ends the terminal
            const got = await rifty.terminal(line);
            if (REFUSED.test(line)) refused(got, `terminal: ${line}`);
            else
              expect
                .soft(got, `terminal: ${line}`)
                .toEqual(typedDeclared(kind, typed(bash('bash', ['-c', line], line))));
          }
        } finally {
          live.dispose();
        }
      });
});

const NO_BIT = ['#!/bin/bash\necho no bit\n', 0o644] as const;
const SH_NO_BIT = ['#!/bin/sh\necho no bit\n', 0o644] as const;
const CRLF = ['#!/bin/bash\r\necho CRLF\n', 0o755] as const;
/** What a bash or sh process and `spawn` make of two files named `pick` (`#!` line, mode). */
const CANDIDATES: Record<string, Files> = {
  'a relative interpreter, absent': { 'first/pick': ['#!none/interp\n', 0o755] },
  'a relative interpreter, a directory': { 'first/pick': ['#!./idir\n', 0o755] },
  'an interpreter linked to nothing': { 'first/pick': ['#!/work/dangling\n', 0o755] },
  'an interpreter whose own is absent': { 'first/pick': ['#!/work/broken\n', 0o755] },
  'CRLF, no execute bit': { 'first/pick': [CRLF[0], 0o644] },
  'absent, no execute bit': { 'first/pick': ['#!/usr/bin/no-such-interp\n', 0o644] },
  'a project file as interpreter, no execute bit': { 'first/pick': ['#!/work/interp\n', 0o644] },
  'CRLF, no execute bit, alone': { 'first/pick': [CRLF[0], 0o644], 'second/pick': { link: 'no' } },
  'CRLF, then no execute bit': { 'first/pick': CRLF, 'second/pick': NO_BIT },
  'no execute bit, then CRLF': { 'first/pick': NO_BIT, 'second/pick': CRLF },
  'a directory, then no execute bit': { 'first/pick/.keep': ['', 0o644], 'second/pick': NO_BIT },
};

describe.runIf(process.platform === 'linux')('which candidate is fit to start', () => {
  const lines = [
    'pick',
    'pick; echo $?',
    'exec pick',
    'command -v pick',
    'which pick',
    'env pick',
    'echo | xargs pick',
  ];
  it.each(Object.entries(CANDIDATES))('%s', async (kind, candidates) => {
    const tree: Files = {
      'second/pick': SECOND,
      'idir/.keep': ['', 0o644],
      dangling: { link: '/work/gone' },
      broken: ['#!/usr/bin/no-such-interp\n', 0o755],
      interp: ['#!/bin/sh\n', 0o755],
      ...candidates,
    };
    const live = host(tree);
    try {
      const env = { PATH: 'first:second:/usr/bin:/bin', HOME: '/home/u' };
      const rifty = machine(tree, env);
      // Alone it is ENOENT to `spawn`, `env` and `xargs` here, EACCES there: pinned by
      // exec-commands.test.ts and xargs-gnu.test.ts.
      const alone = kind.endsWith('alone');
      const rows = (alone ? lines.slice(0, -2) : lines).flatMap((line) => [
        ['bash', '-c', line],
        ['sh', '-c', line],
      ]);
      if (!alone) rows.push(['pick']);
      for (const [file, ...args] of rows) {
        const label = [file, ...args].join(' ');
        const answer = recorded(
          `fit|${kind}|${label}`,
          () => live.run('/work', file!, args, env),
          GNU_ENV || !label.includes('env'),
        );
        expect.soft(await rifty.child(file!, args), label).toEqual(answer);
      }
    } finally {
      live.dispose();
    }
  });

  // The kernel's ELOOP: dash goes on past it.
  it('an interpreter that is its own', async () => {
    const self = ['#!/work/first/pick\n', 0o755] as const;
    const tree: Files = { 'first/pick': self, 'second/pick': SECOND };
    const live = host(tree);
    try {
      const env = { PATH: 'first:second:/usr/bin:/bin', HOME: '/home/u' };
      const answer = recorded('fit|own|sh -c pick', () =>
        live.run('/work', 'sh', ['-c', 'pick'], env),
      );
      expect(await machine(tree, env).child('sh', ['-c', 'pick'])).toEqual(answer);
    } finally {
      live.dispose();
    }
  });
});

// Linux runs a `#!` interpreter that is itself a script; rifty does not: refused by name, still named.
describe.runIf(process.platform === 'linux')('a project file as the interpreter', () => {
  it.each([
    ['/work/interp', 'interpreter-file'],
    ['./interp', 'relative-interpreter-file'],
  ])('%s: starting it is a named refusal; naming it is the first hit', async (interp, row) => {
    const tree: Files = {
      'first/pick': [`#!${interp}\necho FIRST\n`, 0o755],
      'second/pick': SECOND,
      interp: ['#!/bin/sh\necho "interp: $*"\n', 0o755],
    };
    const live = host(tree);
    try {
      const env = { PATH: 'first:second:/usr/bin:/bin', HOME: '/home/u' };
      const rifty = machine(tree, env);
      const bash = (file: string, args: string[]) =>
        recorded(`${row}|${[file, ...args].join(' ')}`, () => live.run('/work', file, args, env));
      expect(bash('bash', ['-c', 'pick a'])).toMatchObject({ stdout: 'interp: first/pick a\n' });
      for (const [file, ...args] of [
        ['bash', '-c', 'pick'],
        ['sh', '-c', 'pick'],
        ['bash', '-c', 'exec pick'],
      ])
        refused(
          await rifty.child(file!, args),
          [file, ...args].join(' '),
          'shell.exec.interpreter-file',
        );
      refused(await rifty.terminal('pick'), 'terminal: pick', 'shell.exec.interpreter-file');
      for (const [file, ...args] of [
        ['bash', '-c', 'command -v pick; which pick'],
        ['sh', '-c', 'command -v pick; which pick'],
      ])
        expect.soft(await rifty.child(file!, args), args[1]).toEqual(bash(file!, args));
    } finally {
      live.dispose();
    }
  });
});

// A file before the program dir holding the name of a builtin (`echo`) or a program of this machine
// (`basename`); the terminal's own commands win there (command-resolver.ts), so no terminal row.
describe.runIf(process.platform === 'linux')(
  'a broken file named as a command of this shell',
  () => {
    it.each(Object.keys(FIRST))('%s', async (kind) => {
      const tree: Files = {
        'first/echo': [FIRST[kind]!, 0o755],
        'first/basename': [FIRST[kind]!, 0o755],
        'idir/.keep': ['', 0o644],
        'noexec-interp': ['echo noexec\n', 0o644],
      };
      const live = host(tree);
      try {
        const env = { PATH: 'first:/usr/bin:/bin', HOME: '/home/u' };
        const rifty = machine(tree, env);
        for (const line of ['echo hi', 'basename /a/b', 'command -v basename', 'command -v echo'])
          for (const file of ['bash', 'sh']) {
            const label = `${file} -c ${line}`;
            const answer = recorded(
              `command-name|${kind}|${label}`,
              () => live.run('/work', file, ['-c', line], env),
              GNU_ENV || kind !== 'env-missing',
            );
            expect.soft(await rifty.child(file, ['-c', line]), label).toEqual(answer);
          }
      } finally {
        live.dispose();
      }
    });
  },
);

// The terminal's upward `node_modules/.bin` comes after PATH (command-resolver.ts): to it, each of
// those dirs is a PATH entry after PATH's, spelled absolute; bash with that PATH is the answer.
describe.runIf(process.platform === 'linux')('a bash launcher without its execute bit', () => {
  const LAUNCHER_LINES = ['which disabled', 'command -v disabled', 'type disabled', 'disabled'];
  it.each([
    ['on PATH', false, 'node_modules/.bin:/usr/bin:/bin'],
    ['in the upward .bin', false, '/usr/bin:/bin'],
    [
      'on PATH, a parent .bin runs it',
      true,
      'node_modules/.bin:../node_modules/.bin:/usr/bin:/bin',
    ],
    ['in the upward .bin, a parent .bin runs it', true, '/usr/bin:/bin'],
  ])('%s', async (label, parent, path) => {
    const tree: Files = { 'w/node_modules/.bin/disabled': ['#!/bin/bash\necho ran\n', 0o644] };
    if (parent) tree['node_modules/.bin/disabled'] = ['#!/bin/bash\necho parent\n', 0o755];
    const live = host(tree);
    try {
      const env = { PATH: path, HOME: '/home/u' };
      const upward = ['/work/w', ...(parent ? ['/work'] : [])].map((d) => `${d}/node_modules/.bin`);
      const hostEnv = { ...env, PATH: path.includes('.bin') ? path : [path, ...upward].join(':') };
      const rifty = machine(tree, env, '/work/w');
      for (const line of LAUNCHER_LINES) {
        const got = await rifty.terminal(line);
        if (REFUSED.test(line)) refused(got, line);
        else {
          const answer = recorded(`launcher|${label}|bash -c ${line}`, () =>
            live.run('/work/w', 'bash', ['-c', line], hostEnv),
          );
          expect.soft(got, line).toEqual(typed(answer));
        }
      }
    } finally {
      live.dispose();
    }
  });
});

/** npm 11 in `/work/w`, on this machine. */
const NPM = {
  PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
  HOME: '/work',
  npm_config_offline: 'true',
  npm_config_update_notifier: 'false',
};
const W = 'w/node_modules/.bin/';
const PARENT = 'node_modules/.bin/';

// npm's sh starts it on a PATH of each ancestor's `.bin` (npm 11), past the one without its bit; the
// first `.bin` that holds the name, bit or not, stays first there.
it.runIf(process.platform === 'linux')('npx runs the launcher npm runs', async () => {
  const tree: Files = {
    'w/package.json': ['{"name":"w","version":"1.0.0"}', 0o644],
    [`${W}disabled`]: ['#!/bin/bash\necho ran\n', 0o644],
    [`${PARENT}disabled`]: ['#!/bin/bash\necho parent\n', 0o755],
    [`${W}outer`]: ['#!/bin/bash\necho ran\n', 0o644],
    [`${PARENT}outer`]: ['#!/bin/bash\nhelper\n', 0o755],
    [`${W}helper`]: ['#!/bin/bash\necho helper of w\n', 0o755],
    [`${PARENT}helper`]: ['#!/bin/bash\necho helper of the parent\n', 0o755],
  };
  const live = host(tree);
  try {
    const env = { PATH: '/usr/bin:/bin', HOME: '/home/u' };
    for (const line of ['npx --no-install disabled', 'npx --no-install outer']) {
      const [file, ...args] = line.split(' ');
      const answer = recorded(`npx|${line}`, () => live.run('/work/w', file!, args, NPM));
      const got = await machine(tree, env, '/work/w').terminal(line, {
        npxContext: async (_vfs, ctx, _bin, binDir) => ({
          cwd: ctx.cwd,
          env: { ...ctx.env, PATH: `${binDir}:${ctx.env.PATH}` },
        }),
      });
      expect.soft(got, line).toEqual(answer);
    }
  } finally {
    live.dispose();
  }
});

// An npm script's line is dash's: past a launcher that does not start. `npx` stops at one whose
// interpreter does not (declared, backlog/shell/sh-executor-dash-differences), as on main.
describe.runIf(process.platform === 'linux')('a launcher that does not start, by npm', () => {
  const BINS: Record<string, readonly [first: Files[string], parent?: Files[string]]> = {
    ...Object.fromEntries(
      ['crlf', 'absent', 'not-executable'].flatMap((kind) => [
        [kind, [[FIRST[kind]!, 0o755]]],
        [`${kind}, a parent's`, [[FIRST[kind]!, 0o755], SECOND]],
      ]),
    ),
    "no execute bit, a parent's CRLF": [NO_BIT, CRLF],
    "a project file as interpreter, no execute bit, a parent's CRLF": [
      ['#!/work/interp\n', 0o644],
      CRLF,
    ],
  };
  it.each(Object.entries(BINS))('npm run: %s', async (kind, [first, parent]) => {
    const tree: Files = {
      'w/package.json': ['{"name":"w","version":"1.0.0","scripts":{"go":"pick"}}', 0o644],
      [`${W}pick`]: first,
      ...(parent && { [`${PARENT}pick`]: parent }),
      'noexec-interp': ['echo noexec\n', 0o644],
      interp: ['#!/bin/sh\n', 0o755],
    };
    const live = host(tree);
    try {
      const answer = recorded(`npm run|${kind}`, () =>
        live.run('/work/w', 'npm', ['--silent', 'run', 'go'], NPM),
      );
      const env = { PATH: `/work/${W}:/work/${PARENT}:/usr/bin:/bin`, HOME: '/home/u' };
      const got = await machine(tree, env, '/work/w').terminal('pick', { shName: 'sh' });
      expect(got).toEqual(answer);
    } finally {
      live.dispose();
    }
  });

  // Declared there too: a sh launcher starts here without its bit, past another as alone.
  it.each<[string, Files]>([
    ['alone', {}],
    ['past CRLF', { [`${W}pick`]: CRLF }],
  ])('npm run: a sh launcher without its bit, %s', async (where, first) => {
    const tree: Files = {
      'w/package.json': ['{"name":"w","version":"1.0.0","scripts":{"go":"pick"}}', 0o644],
      [`${PARENT}pick`]: SH_NO_BIT,
      ...first,
    };
    const live = host(tree);
    try {
      const npm = recorded(`npm run|a sh launcher without its bit, ${where}`, () =>
        live.run('/work/w', 'npm', ['--silent', 'run', 'go'], NPM),
      );
      expect(npm).toMatchObject({ stdout: '', stderr: 'sh: 1: pick: Permission denied\n' });
      const env = { PATH: `/work/${W}:/work/${PARENT}:/usr/bin:/bin`, HOME: '/home/u' };
      const got = await machine(tree, env, '/work/w').terminal('pick', { shName: 'sh' });
      expect(got).toEqual({ stdout: 'no bit\n', stderr: '', status: 0 });
    } finally {
      live.dispose();
    }
  });

  it('npx: CRLF, a parent has one', async () => {
    const tree: Files = {
      'w/package.json': ['{"name":"w","version":"1.0.0"}', 0o644],
      [`${W}pick`]: CRLF,
      [`${PARENT}pick`]: SECOND,
    };
    const live = host(tree);
    try {
      const line = 'npx --no-install pick';
      const args = ['--no-install', 'pick'];
      const npm = recorded(`npx|crlf|${line}`, () => live.run('/work/w', 'npx', args, NPM));
      expect(npm).toMatchObject({ stdout: 'SECOND\n', status: 0 });
      const env = { PATH: '/usr/bin:/bin', HOME: '/home/u' };
      expect(await machine(tree, env, '/work/w').terminal(line)).toEqual({
        stdout: '',
        stderr: 'pick: /bin/bash^M: bad interpreter: No such file or directory\n',
        status: 126,
      });
    } finally {
      live.dispose();
    }
  });
});

// Here a sh or node launcher starts without its bit (backlog/shell/sh-executor-dash-differences), yet
// not in place of a nearer one without its own.
it.runIf(process.platform === 'linux')('two launchers without their bit', async () => {
  const tree: Files = {
    [`${W}pick`]: NO_BIT,
    [`${PARENT}pick`]: SH_NO_BIT,
  };
  const live = host(tree);
  try {
    const env = { PATH: '/usr/bin:/bin', HOME: '/home/u' };
    const onPath = {
      ...env,
      PATH: `${env.PATH}:/work/${W.slice(0, -1)}:/work/${PARENT.slice(0, -1)}`,
    };
    for (const line of ['pick', 'which pick', 'command -v pick']) {
      const answer = recorded(`two launchers|bash -c ${line}`, () =>
        live.run('/work/w', 'bash', ['-c', line], onPath),
      );
      expect.soft(await machine(tree, env, '/work/w').terminal(line), line).toEqual(typed(answer));
    }
  } finally {
    live.dispose();
  }
});
