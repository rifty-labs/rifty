import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { createShellChildCommands } from '../src/child-commands.ts';
import { type Reading, shProcess } from './_sh-handoff.ts';

const bin = '/p/node_modules/.bin/tool';

/** Every spelling starts sh; what rifty lacks sh itself names, before the file's first effect. */
async function starts(source: string | Uint8Array, end?: Reading) {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/p/node_modules/.bin', { recursive: true });
  fs.writeFileSync(bin, typeof source === 'string' ? new TextEncoder().encode(source) : source);
  fs.symlinkSync('tool', '/p/node_modules/.bin/linked');
  const commands = createShellChildCommands({ fileSystem: () => linkView(fs) });
  for (const [file, zero] of <const>[
    ['tool', bin],
    ['linked', '/p/node_modules/.bin/linked'],
    ['./node_modules/.bin/tool', './node_modules/.bin/tool'],
  ]) {
    const found = commands.lookup(file, ['a'], {
      cwd: '/p',
      env: { PATH: '/p/node_modules/.bin:/bin' },
      programs: ['node'],
    });
    expect(found, file).toMatchObject({ kind: 'sh', argv: [zero, 'a'] });
    if (end) expect(await shProcess(fs, [zero, 'a'], { cwd: '/p', env: {} }), file).toEqual(end);
  }
}

it.each([
  ['echo "$1"', null],
  ['if false; then umask 022; fi', 'shell.builtin'],
  ['v=$(echo ok; while true; do echo $-; done)', 'shell.special-parameter'],
  ['case x in y) sleep 1 &\n;; esac', 'shell.background'],
])('sh reads the whole file before its first effect: %s', async (tail, feature) => {
  for (const head of [
    '',
    '#!/bin/sh',
    '#!/usr/bin/sh',
    '#!/usr/bin/env sh',
    '#!/usr/bin/env -S sh',
  ])
    await starts(
      `${head}\necho ran\n${tail}\n`,
      feature === null
        ? [0, 'ran\na\n', '']
        : [1, '', expect.stringContaining(`sh: Not implemented: ${feature} (${bin}: line `)],
    );
});

it('a real pnpm launcher starts sh', async () => {
  await starts(readFileSync(new URL('../../../node_modules/.bin/vitest', import.meta.url)));
});

it.each([0, 255])('refuses binary input with byte %d', async (byte) => {
  const refused = `sh: Not implemented: shell.script.encoding (${bin})\n`;
  await starts(new Uint8Array([byte]), [1, '', refused]);
});

// Linux: the interpreter gets its words, then the file.
it("the `#!` line's own sh words come before the file", () => {
  const start = (head: string) => {
    const fs = new MemoryFsSync();
    fs.loadFixture({ '/p/f': `${head}\necho x\n`, '/p/other': 'echo o\n' });
    const at = { cwd: '/p', env: {}, programs: [] };
    return createShellChildCommands({ fileSystem: () => linkView(fs) }).lookup('./f', ['a'], at);
  };
  for (const head of ['#!/bin/sh -e', '#! /bin/sh  -e ', '#!/usr/bin/env -S sh -e'])
    expect(start(head)).toMatchObject({ kind: 'sh', argv: ['-e', './f', 'a'] });
  expect(start('#!/usr/bin/env -S sh other')).toMatchObject({
    kind: 'sh',
    argv: ['other', './f', 'a'],
  });
  expect(start('#!/usr/bin/env -S sh -c echo').kind).toBe('program');
  expect(start('#!/bin/sh -v')).toMatchObject({
    kind: 'refusal',
    error: { message: expect.stringContaining('child_process.sh.invocation') },
  });
});

/** `spawn(file)` from `/p`: `/p/bin` links to `node_modules/.bin`, a sh file in each dir. */
function spawned(file: string, path: string, cwd = '/p') {
  const fs = linkView(new MemoryFsSync());
  fs.mkdirSync('/p/node_modules/.bin', { recursive: true });
  for (const at of ['/p/node_modules/x', '/p/node_modules/.bin/tool'])
    fs.writeFileSync(at, new TextEncoder().encode('#!/bin/sh\necho x\n'), 0o755);
  fs.symlinkSync('node_modules/.bin', '/p/bin');
  return createShellChildCommands({ fileSystem: () => fs }).lookup(file, ['a'], {
    cwd,
    env: { PATH: path },
    programs: ['node'],
  });
}

// Node's spawn, live: PATH `sub` → `$0` `sub/t`, `./sub` → `./sub/t`, `sub/` → `sub//t`, `` → `t`.
it.each([
  ['node_modules/.bin:/bin', '/p', 'node_modules/.bin/tool'],
  ['./node_modules/.bin/:/bin', '/p', './node_modules/.bin//tool'],
  [':/bin', '/p/node_modules/.bin', 'tool'],
])('spawn spells $0 as execvp does for PATH %s', (path, cwd, zero) => {
  expect(spawned('tool', path, cwd)).toMatchObject({ kind: 'sh', argv: [zero, 'a'] });
});

// open/execve walk each component: `bin/..` is `node_modules`, the link's target's parent.
it('spawn reaches a path as the kernel does, `..` after a link physical', () => {
  expect(spawned('./bin/../x', '/bin')).toMatchObject({
    kind: 'sh',
    argv: ['./bin/../x', 'a'],
  });
  expect(spawned('./x/../bin/tool', '/bin')).toEqual({ kind: 'error', code: 'ENOENT' });
});

// The resolved file runs as `node <the pathname as written> <words>` in the physical cwd; node's
// own parse makes `argv[1]` of it (Node 24: `<cwd>/node_modules/.bin/pkg`, read live in
// tests/integration/shell-argv-as-written.test.ts D1/D2).
it('spawn hands a node file to node as written, in the physical cwd, the words untouched', () => {
  const fs = linkView(new MemoryFsSync());
  fs.mkdirSync('/p/node_modules/.bin', { recursive: true });
  fs.mkdirSync('/p/node_modules/pkg', { recursive: true });
  fs.writeFileSync(
    '/p/node_modules/pkg/bin.cjs',
    new TextEncoder().encode('#!/usr/bin/env node\n'),
    0o755,
  );
  fs.symlinkSync('../pkg/bin.cjs', '/p/node_modules/.bin/pkg');
  const lookup = (file: string) =>
    createShellChildCommands({ fileSystem: () => fs }).lookup(
      file,
      ['/p/node_modules/pkg/bin.cjs'],
      {
        cwd: '/p',
        env: { PATH: 'node_modules/.bin:/bin' },
        programs: ['node'],
      },
    );
  for (const [file, spelled] of [
    ['pkg', 'node_modules/.bin/pkg'],
    ['./node_modules/.bin/pkg', './node_modules/.bin/pkg'],
  ] as const)
    expect(lookup(file), file).toEqual({
      kind: 'node',
      argv: [spelled, '/p/node_modules/pkg/bin.cjs'],
      cwd: '/p',
    });
});

// sh's `$0` is its argv[0] as the caller spelled it (Node 24: `sh: 0: cannot open …`).
it('spawn of sh found on PATH names it as spelled', async () => {
  const found = createShellChildCommands({ fileSystem: () => linkView(new MemoryFsSync()) }).lookup(
    'sh',
    ['absent'],
    { cwd: '/', env: { PATH: '/usr/bin:/bin' }, programs: ['node'] },
  );
  let stderr = '';
  const exit =
    found.kind === 'program' &&
    (await found.run({
      cwd: '/',
      env: {},
      stdout: { write: () => undefined },
      stderr: {
        write: (chunk) => {
          stderr += String(chunk);
        },
      },
      programs: [],
      spawn: () => Promise.reject(new Error('no child')),
    }));
  expect([exit, stderr]).toEqual([
    { code: 2, signal: null },
    'sh: 0: cannot open absent: No such file\n',
  ]);
});

// execve of a directory is EACCES, whatever its name.
it('spawn of a directory where sh lives is EACCES', () => {
  const fs = linkView(new MemoryFsSync());
  fs.mkdirSync('/bin/sh', { recursive: true });
  expect(
    createShellChildCommands({ fileSystem: () => fs }).lookup('/bin/sh', ['-c', 'echo hi'], {
      cwd: '/',
      env: { PATH: '/bin' },
      programs: ['node'],
    }),
  ).toEqual({ kind: 'error', code: 'EACCES' });
});

// Declared (backlog shell/sh-executor-dash-differences): spawn's errors are ENOENT or EACCES
// only. Node 24, live: a file as a directory is ENOTDIR, a link loop ELOOP, on PATH too.
describe.runIf(process.platform === 'linux')('declared differences from Node', () => {
  it.each([
    ['./tool/.', '/bin', 'ENOTDIR', { kind: 'error', code: 'ENOENT' }],
    ['./loop', '/bin', 'ELOOP', { kind: 'error', code: 'ENOENT' }],
    ['tool', 'lp:.', 'ELOOP', { kind: 'sh', argv: ['./tool'], run: expect.any(Function) }],
  ])('spawn %s with PATH %s', (file, path, theirs, ours) => {
    const cwd = mkdtempSync(join(tmpdir(), 'rifty-spawn-'));
    const fs = linkView(new MemoryFsSync());
    try {
      for (const at of [cwd, `${cwd}/lp`]) {
        mkdirSync(at, { recursive: true });
        fs.mkdirSync(at, { recursive: true });
      }
      writeFileSync(`${cwd}/tool`, '#!/bin/sh\n', { mode: 0o755 });
      fs.writeFileSync(`${cwd}/tool`, new TextEncoder().encode('#!/bin/sh\n'), 0o755);
      for (const [link, target] of [
        ['loop', 'loop'],
        ['lp/tool', 'tool'],
      ]) {
        symlinkSync(target!, `${cwd}/${link}`);
        fs.symlinkSync(target!, `${cwd}/${link}`);
      }
      const r = spawnSync(file, [], { cwd, env: { PATH: path } });
      expect((r.error as NodeJS.ErrnoException | undefined)?.code).toBe(theirs);
      expect(
        createShellChildCommands({ fileSystem: () => fs }).lookup(file, [], {
          cwd,
          env: { PATH: path },
          programs: ['node'],
        }),
      ).toEqual(ours);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  // dash names its `-c` error by argv[0]; rifty's `sh -c` by `sh`.
  it('spawn /usr/bin/sh -c without a line: the name of the error', async () => {
    const node = spawnSync('/usr/bin/sh', ['-c'], { encoding: 'utf8' });
    const found = createShellChildCommands({
      fileSystem: () => linkView(new MemoryFsSync()),
    }).lookup('/usr/bin/sh', ['-c'], { cwd: '/', env: { PATH: '/bin' }, programs: ['node'] });
    let stderr = '';
    const exit =
      found.kind === 'program' &&
      (await found.run({
        cwd: '/',
        env: {},
        stdout: { write: () => undefined },
        stderr: {
          write: (chunk) => {
            stderr += String(chunk);
          },
        },
        programs: [],
        spawn: () => Promise.reject(new Error('no child')),
      }));
    expect([node.status, node.stderr]).toEqual([2, '/usr/bin/sh: 0: -c requires an argument\n']);
    expect([exit, stderr]).toEqual([{ code: 2, signal: null }, 'sh: 0: -c requires an argument\n']);
  });
});

// The kernel hands an interpreter the file as spelled (Decision 167).
it.runIf(process.platform === 'linux')(
  'spawn of a link to an env chain: the file the interpreter gets',
  () => {
    const cwd = mkdtempSync(join(tmpdir(), 'rifty-spawn-'));
    const fs = linkView(new MemoryFsSync());
    try {
      fs.mkdirSync(cwd, { recursive: true });
      for (const [name, text] of [
        ['interp', '#!/bin/sh\necho "$1"\n'],
        ['original', `#!/usr/bin/env ${cwd}/interp\n`],
      ]) {
        writeFileSync(`${cwd}/${name}`, text!, { mode: 0o755 });
        fs.writeFileSync(`${cwd}/${name}`, new TextEncoder().encode(text!), 0o755);
      }
      symlinkSync('original', `${cwd}/linked`);
      fs.symlinkSync('original', `${cwd}/linked`);
      const { stdout } = spawnSync('./linked', [], {
        cwd,
        env: { PATH: '/bin' },
        encoding: 'utf8',
      });
      expect(stdout).toBe('./linked\n');
      expect(
        createShellChildCommands({ fileSystem: () => fs }).lookup('./linked', [], {
          cwd,
          env: { PATH: '/bin' },
          programs: ['node'],
        }),
      ).toMatchObject({ kind: 'sh', argv: [`${cwd}/interp`, stdout.trim()] });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);
