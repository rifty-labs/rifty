import { syncMirror } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { createShellChildCommands } from '../src/child-commands.ts';
import { CORE_COMMAND_NAMES, SHELL_RUN_PROGRAM_NAMES } from '../src/command-names.ts';
import { type ChildCommandLookup, createExecChildCommands } from '../src/exec-commands.ts';

/**
 * The executor of a sandbox without the shell (exec-commands.ts) against the stock one: the same
 * answer for every exec of a file, the runtime's programs and every miss; where the stock one
 * reaches sh (`/bin/sh` by any spelling, a sh file) or a command of sh, a refusal naming the
 * capability.
 */
const NODE_FILE = '#!/usr/bin/env node\nconsole.log("hi");\n';
const files = {
  '/p/hello': NODE_FILE,
  '/p/node_modules/.bin/hello-bin': NODE_FILE,
  '/p/sh-file': '#!/bin/sh\necho hi\n',
  '/p/env-sh': '#!/usr/bin/env sh\necho hi\n',
  '/p/plain': 'echo hi\n',
  '/p/exec-target': '#!/bin/sh\nexec ./hello\n',
  '/p/env-ls': '#!/usr/bin/env ls\n',
  '/p/env-missing': '#!/usr/bin/env nothing-here\n',
  '/p/bad': '#!/opt/nothing\n',
  '/p/dir/a': '',
};
const at = {
  cwd: '/p',
  env: { PATH: '/p/node_modules/.bin:/usr/local/bin:/usr/bin:/bin' },
  programs: ['node', 'ps', 'kill'],
};
// The shell-less executor reads the realm's sync mirror; the stock one is given the same.
const mirror = syncMirror();
for (const [path, text] of Object.entries(files)) {
  mirror.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
  mirror.writeFileSync(path, new TextEncoder().encode(text));
}
const less = createExecChildCommands();
const stock = createShellChildCommands({ fileSystem: () => mirror });

function lookup(file: string, args: readonly string[] = []) {
  return { less: less.lookup(file, args, at), stock: stock.lookup(file, args, at) };
}

const ABSENT = "the shell is not in this sandbox: add the 'shell' capability";
/** sh by any way in; that stock's own refusals (some invocations, a sh file) stay, said too. */
const shAbsent = `Not implemented: sh (${ABSENT} (with it, sh answers as in the stock sandbox, which refuses some sh invocations and a sh file outside a COI Worker))`;
/** A command of sh: stock's refusal (run it through sh -c), which needs the shell. */
const commandAbsent = (name: string) =>
  `Not implemented: child_process.spawn.shell-command ('${name}' is a command of rifty's sh, not a program file, and ${ABSENT} to run it through sh -c (exec, shell: true))`;
const refusal = (found: ChildCommandLookup) =>
  found.kind === 'refusal' ? `${found.error.name} ${found.error.message}` : found.kind;

describe('exec without the shell', () => {
  it.each([
    ['sh', ['-c', 'echo hi'], 'program'],
    ['sh', [], 'refusal'],
    ['sh', ['-c', 'echo $0', 'x'], 'refusal'],
    ['sh', ['-e', '-c', 'echo hi'], 'refusal'],
    ['sh', ['-'], 'refusal'],
    ['sh', ['./sh-file'], 'sh'],
    ['/bin/sh', ['-c', 'echo hi'], 'program'],
    ['/usr/bin/sh', ['-c', 'echo hi'], 'program'],
    ['/usr/bin/../bin/sh', ['-c', 'echo hi'], 'program'],
    ['./sh-file', [], 'sh'],
    ['./env-sh', [], 'sh'],
    ['./plain', [], 'sh'],
    ['./exec-target', [], 'sh'],
  ] as const)('%s %j reaches sh on stock (%s): refused naming the shell', (file, args, kind) => {
    const found = lookup(file, args);
    expect(found.stock.kind).toBe(kind);
    // What stock refuses here is what the set's text defers to: an invocation of sh it lacks.
    if (kind === 'refusal')
      expect(refusal(found.stock)).toMatch(
        /^NotImplementedError Not implemented: child_process\.sh\.invocation /,
      );
    expect(refusal(found.less)).toBe(`NotImplementedError ${shAbsent}`);
  });

  it('every name stock answers as a command of sh is refused by that name; its misses stay ENOENT', () => {
    const names = [...CORE_COMMAND_NAMES, 'npm', 'bash', 'kill', 'ps', 'node', 'nothing-here'];
    const answers = names.map((name) => [name, refusal(lookup(name).less)]);
    const stockAnswers = names.map((name) => [name, refusal(lookup(name).stock)]);
    const shellCommand = (name: string) =>
      `NotImplementedError Not implemented: child_process.spawn.shell-command ('${name}' is a command of rifty's sh, not a program file; run it through sh -c (exec, shell: true))`;
    expect(stockAnswers).toEqual(
      names.map((name) => [
        name,
        SHELL_RUN_PROGRAM_NAMES.has(name)
          ? shellCommand(name)
          : ['kill', 'ps', 'node'].includes(name)
            ? 'machine'
            : 'error',
      ]),
    );
    expect(answers).toEqual(
      names.map((name) => {
        const answer = refusal(lookup(name).stock);
        return [
          name,
          answer.startsWith('NotImplementedError')
            ? `NotImplementedError ${commandAbsent(name)}`
            : answer,
        ];
      }),
    );
    expect(lookup('npm').less).toEqual({ kind: 'error', code: 'ENOENT' });
    expect(refusal(lookup('/bin/ls').less)).toBe(`NotImplementedError ${commandAbsent('ls')}`);
    expect(refusal(lookup('./env-ls').stock)).toMatch(/child_process\.spawn\.shell-command/);
    expect(refusal(lookup('./env-ls').less)).toBe(`NotImplementedError ${commandAbsent('ls')}`);
  });

  it.each([
    ['./hello', { kind: 'node', argv: ['./hello'], cwd: '/p' }],
    ['/p/hello', { kind: 'node', argv: ['/p/hello'], cwd: '/p' }],
    ['hello-bin', { kind: 'node', argv: ['/p/node_modules/.bin/hello-bin'], cwd: '/p' }],
    ['node', { kind: 'machine', name: 'node' }],
    ['/bin/kill', { kind: 'machine', name: 'kill' }],
    ['missing', { kind: 'error', code: 'ENOENT' }],
    ['./missing', { kind: 'error', code: 'ENOENT' }],
    ['./bad', { kind: 'error', code: 'ENOENT' }],
    ['./dir', { kind: 'error', code: 'EACCES' }],
  ] as const)('%s: as stock', (file, expected) => {
    const found = lookup(file, []);
    expect(found.less).toEqual(expected);
    expect(found.stock).toEqual(expected);
  });

  it("with the npm image, `npx` is its file on PATH, not sh's command: as stock", () => {
    const npx = '/usr/local/bin/npx';
    mirror.mkdirSync('/usr/local/bin', { recursive: true });
    mirror.writeFileSync(npx, new TextEncoder().encode(NODE_FILE));
    const external = { externalNpx: () => true };
    const lessNpm = createExecChildCommands(external);
    const stockNpm = createShellChildCommands({ fileSystem: () => mirror, ...external });
    // `/bin` first: stock passes its `npx` (sh's) by, as the npm image puts its own later on PATH.
    const where = { ...at, env: { PATH: '/bin:/usr/local/bin' } };
    const found = { kind: 'node', argv: [npx], cwd: '/p' };
    try {
      expect(lessNpm.lookup('npx', [], where)).toEqual(found);
      expect(stockNpm.lookup('npx', [], where)).toEqual(found);
      mirror.rmSync(npx, {});
      expect(lessNpm.lookup('npx', [], where)).toEqual({ kind: 'error', code: 'ENOENT' });
      expect(stockNpm.lookup('npx', [], where)).toEqual({ kind: 'error', code: 'ENOENT' });
    } finally {
      mirror.rmSync(npx, { force: true });
    }
  });

  it('a host program found by name is `node <its file>`, in PATH order beside the files', async () => {
    const npm = '/usr/local/lib/node_modules/npm/bin/npm-cli.js';
    const host = { nodePrograms: () => ({ npm }) };
    const lessNpm = createExecChildCommands(host);
    const stockNpm = createShellChildCommands({ fileSystem: () => mirror, ...host });
    const found = { kind: 'node', argv: [npm, 'run', 'x'], cwd: '/p' };
    for (const file of ['npm', '/usr/local/bin/npm']) {
      expect(lessNpm.lookup(file, ['run', 'x'], at)).toEqual(found);
      expect(stockNpm.lookup(file, ['run', 'x'], at)).toEqual(found);
    }
    const elsewhere = { ...at, env: { PATH: '/p' } };
    expect(stockNpm.lookup('npm', [], elsewhere)).toEqual({ kind: 'error', code: 'ENOENT' });

    /** What `sh -c 'npm run x'` starts. */
    const throughSh = async () => {
      const started: unknown[] = [];
      const sh = stockNpm.lookup('sh', ['-c', 'npm run x'], at);
      if (sh.kind !== 'program') throw new Error(sh.kind);
      await sh.run({
        cwd: '/p',
        env: at.env,
        stdout: { write: () => {} },
        stderr: { write: () => {} },
        spawn: async (_file, _args, target) => {
          started.push(target);
          return { code: 0, signal: null };
        },
        programs: [],
      });
      return started;
    };
    expect(await throughSh()).toEqual([found]);
    // The project's own npm is earlier on PATH.
    const own = '/p/node_modules/.bin/npm';
    mirror.writeFileSync(own, new TextEncoder().encode(NODE_FILE));
    try {
      const local = { kind: 'node', argv: [own, 'run', 'x'], cwd: '/p' };
      expect(stockNpm.lookup('npm', ['run', 'x'], at)).toEqual(local);
      expect(await throughSh()).toEqual([local]);
    } finally {
      mirror.rmSync(own, {});
    }
  });

  it("env's miss runs as on stock: 127 and GNU env's message", async () => {
    const found = lookup('./env-missing');
    expect(found.less.kind).toBe('program');
    const stderr: string[] = [];
    const run = found.less.kind === 'program' ? found.less.run : undefined;
    const exit = await run?.({
      cwd: '/p',
      env: {},
      stdout: { write: () => {} },
      stderr: { write: (chunk) => stderr.push(String(chunk)) },
      spawn: async () => ({ code: 0, signal: null }),
      programs: [],
    });
    expect(exit).toEqual({ code: 127, signal: null });
    expect(stderr.join('')).toBe("/usr/bin/env: 'nothing-here': No such file or directory\n");
    expect(found.stock.kind).toBe('program');
  });
});
