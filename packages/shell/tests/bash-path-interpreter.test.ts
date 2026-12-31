/**
 * A PATH hit whose `#!` interpreter does not start (B39), live against this host's bash and dash:
 * bash stops at it (126 `bad interpreter`), dash's execvp goes on to the next `pick`; naming it
 * (`command -v`, `which`) is the first hit to both.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { NotImplementedError } from '@riftydev/io';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { type ChildCommandFound, createShellChildCommands } from '../src/child-commands.ts';
import type { ChildCommandIo, ChildCommandStdio } from '../src/exec-commands.ts';
import { Shell } from '../src/index.ts';
import { shProcess } from './_sh-handoff.ts';

type Files = Record<string, readonly [text: string, mode: number]>;
interface Result {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly status?: number | null;
  readonly error?: string;
  /** A typed line rifty refuses before it runs. */
  readonly refusal?: string;
}

/** The first `pick` on PATH, by what keeps its interpreter from starting; `dir`: the cwd. */
const FIRST: Record<string, (dir: string) => string> = {
  crlf: () => '#!/bin/bash\r\necho FIRST\n',
  absent: () => '#!/usr/bin/no-such-interp\necho FIRST\n',
  empty: () => '#!\necho FIRST\n',
  directory: (dir) => `#!${dir}/idir\necho FIRST\n`,
  'not-executable': (dir) => `#!${dir}/noexec-interp\necho FIRST\n`,
  'env-missing': () => '#!/usr/bin/env no-such-prog\necho FIRST\n',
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
/** Builtins rifty lacks: a named refusal, whatever PATH holds. */
const REFUSED = /^(type|hash) /u;
// GNU env's words (CI's); another env (uutils) words its miss otherwise.
const GNU_ENV = spawnSync('/usr/bin/env', ['--version'], { encoding: 'utf8' }).stdout.includes(
  'GNU coreutils',
);
const ENV_WORDS = (kind: string, line: string) => kind === 'env-missing' || /env|xargs/u.test(line);

function files(dir: string, kind: string, second: boolean): Files {
  const out: Files = {
    'first/pick': [FIRST[kind]!(dir), 0o755],
    'idir/.keep': ['', 0o644],
    'noexec-interp': ['echo noexec\n', 0o644],
  };
  if (second) out['second/pick'] = ['#!/bin/bash\necho SECOND\n', 0o755];
  LINES.forEach((line, i) => {
    out[`b${i}.sh`] = [`#!/bin/bash\n${line}\n`, 0o755];
    out[`s${i}.sh`] = [`#!/bin/sh\n${line}\n`, 0o755];
  });
  return out;
}

function hostTree(dir: string, tree: Files): void {
  for (const [file, [text, mode]] of Object.entries(tree)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
    chmodSync(join(dir, file), mode);
  }
}

function machine(dir: string, tree: Files, env: Record<string, string>, cwd = dir) {
  const fs = new MemoryFsSync();
  for (const [file, [text, mode]] of Object.entries(tree)) {
    fs.mkdirSync(dirname(join(dir, file)), { recursive: true });
    fs.writeFileSync(join(dir, file), new TextEncoder().encode(text), mode);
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
  async function terminal(line: string): Promise<Result> {
    try {
      const shell = new Shell({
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

function host(dir: string, file: string, args: string[], env: Record<string, string>): Result {
  const r = spawnSync(file, args, {
    cwd: dir,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return r.error
    ? { error: (r.error as NodeJS.ErrnoException).code }
    : { stdout: r.stdout, stderr: r.stderr, status: r.status };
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
        const dir = mkdtempSync(join(tmpdir(), 'rifty-b39-'));
        try {
          const tree = files(dir, kind, second);
          hostTree(dir, tree);
          const env = { PATH: 'first:second:/usr/bin:/bin', HOME: '/home/u' };
          const rifty = machine(dir, tree, env);
          for (const [i, line] of LINES.entries()) {
            if (!GNU_ENV && ENV_WORDS(kind, line)) continue;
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
              else expect.soft(got, label).toEqual(host(dir, file, args, env));
            }
            if (line.startsWith('exec ')) continue; // a typed `exec` ends the terminal
            const got = await rifty.terminal(line);
            if (REFUSED.test(line)) refused(got, `terminal: ${line}`);
            else
              expect
                .soft(got, `terminal: ${line}`)
                .toEqual(typedDeclared(kind, typed(host(dir, 'bash', ['-c', line], env))));
          }
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      });
});

// Linux runs a `#!` interpreter that is itself a script; rifty does not: refused by name, still named.
describe.runIf(process.platform === 'linux')('a project file as the interpreter', () => {
  it('starting it is a named refusal; naming it is the first hit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rifty-b39-'));
    try {
      const tree: Files = {
        'first/pick': [`#!${dir}/interp\necho FIRST\n`, 0o755],
        'second/pick': ['#!/bin/bash\necho SECOND\n', 0o755],
        interp: ['#!/bin/sh\necho "interp: $*"\n', 0o755],
      };
      hostTree(dir, tree);
      const env = { PATH: 'first:second:/usr/bin:/bin', HOME: '/home/u' };
      const rifty = machine(dir, tree, env);
      expect(host(dir, 'bash', ['-c', 'pick a'], env)).toMatchObject({
        stdout: 'interp: first/pick a\n',
      });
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
        expect.soft(await rifty.child(file!, args), args[1]).toEqual(host(dir, file!, args, env));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// A file before the program dir holding the name of a builtin (`echo`) or a program of this machine
// (`basename`); the terminal's own commands win there (command-resolver.ts), so no terminal row.
describe.runIf(process.platform === 'linux')(
  'a broken file named as a command of this shell',
  () => {
    it.each(Object.keys(FIRST).filter((kind) => GNU_ENV || kind !== 'env-missing'))(
      '%s',
      async (kind) => {
        const dir = mkdtempSync(join(tmpdir(), 'rifty-b39-'));
        try {
          const tree: Files = {
            'first/echo': [FIRST[kind]!(dir), 0o755],
            'first/basename': [FIRST[kind]!(dir), 0o755],
            'idir/.keep': ['', 0o644],
            'noexec-interp': ['echo noexec\n', 0o644],
          };
          hostTree(dir, tree);
          const env = { PATH: 'first:/usr/bin:/bin', HOME: '/home/u' };
          const rifty = machine(dir, tree, env);
          for (const line of ['echo hi', 'basename /a/b', 'command -v basename', 'command -v echo'])
            for (const [file, args] of [
              ['bash', ['-c', line]],
              ['sh', ['-c', line]],
            ] as const) {
              const label = [file, ...args].join(' ');
              expect
                .soft(await rifty.child(file, [...args]), label)
                .toEqual(host(dir, file, [...args], env));
            }
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
    );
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
  ])('%s', async (_label, parent, path) => {
    const dir = mkdtempSync(join(tmpdir(), 'rifty-b39-'));
    try {
      const tree: Files = { 'w/node_modules/.bin/disabled': ['#!/bin/bash\necho ran\n', 0o644] };
      if (parent) tree['node_modules/.bin/disabled'] = ['#!/bin/bash\necho parent\n', 0o755];
      hostTree(dir, tree);
      const cwd = join(dir, 'w');
      const env = { PATH: path, HOME: '/home/u' };
      const upward = [cwd, ...(parent ? [dir] : [])].map((d) => join(d, 'node_modules/.bin'));
      const hostEnv = { ...env, PATH: path.includes('.bin') ? path : [path, ...upward].join(':') };
      const rifty = machine(dir, tree, env, cwd);
      for (const line of LAUNCHER_LINES) {
        const got = await rifty.terminal(line);
        if (REFUSED.test(line)) refused(got, line);
        else expect.soft(got, line).toEqual(typed(host(cwd, 'bash', ['-c', line], hostEnv)));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// npm's sh starts it on a PATH of each ancestor's `.bin` (npm 11), past the one without its bit.
it.runIf(process.platform === 'linux')('npx runs the launcher npm runs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-b39-'));
  try {
    const tree: Files = {
      'w/package.json': ['{"name":"w","version":"1.0.0"}', 0o644],
      'w/node_modules/.bin/disabled': ['#!/bin/bash\necho ran\n', 0o644],
      'node_modules/.bin/disabled': ['#!/bin/bash\necho parent\n', 0o755],
    };
    hostTree(dir, tree);
    const cwd = join(dir, 'w');
    const env = { PATH: '/usr/bin:/bin', HOME: '/home/u' };
    const npm = {
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: dir,
      npm_config_offline: 'true',
      npm_config_update_notifier: 'false',
    };
    const line = 'npx --no-install disabled';
    const [file, ...args] = line.split(' ');
    const got = await machine(dir, tree, env, cwd).terminal(line);
    expect(got).toEqual(host(cwd, file!, args, npm));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
