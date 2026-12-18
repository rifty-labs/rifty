import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { createShellChildCommands } from '../src/child-commands.ts';

const bin = '/p/node_modules/.bin/tool';

/** `diagnostic` names the refusal; `null`: the file starts sh with `$0` as execvp spelled it. */
function preflight(source: string | Uint8Array, diagnostic: string | null) {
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
    if (diagnostic === null) expect(found, file).toEqual({ kind: 'sh', argv: [zero, 'a'] });
    else expect(found.kind === 'refusal' && found.error.message, file).toContain(diagnostic);
  }
}

it.each([
  ['echo "$1"', null],
  ['sed -n p', 'shell.script.sed'],
  ['if true; then echo hi', 'shell.script.syntax'],
  ['if false; then echo "$((1+2))"; fi', 'shell.script.arithmetic'],
  ['v=$(echo ok; while true; do break; done)', 'shell.script.while'],
  ['case x in y) cat <<EOF\ncontent\nEOF\n;; esac', 'shell.script.heredoc'],
])('preflights the entire executable before effects in %s', (tail, diagnostic) => {
  for (const head of [
    '',
    '#!/bin/sh',
    '#!/usr/bin/sh',
    '#!/usr/bin/env sh',
    '#!/usr/bin/env -S sh',
  ])
    preflight(`${head}\necho ran >/dev/null\n${tail}\n`, diagnostic);
});

it('a real pnpm launcher starts sh', () => {
  preflight(readFileSync(new URL('../../../node_modules/.bin/vitest', import.meta.url)), null);
});

it.each([0, 255])('refuses binary input with byte %d', (byte) => {
  preflight(new Uint8Array([byte]), 'shell.script.encoding');
});

it.each(['-c echo', 'other'])(
  'refuses sh interpreter arguments %s before reading the wrong input',
  (args) => {
    preflight(`#!/usr/bin/env -S sh ${args}\n(((`, 'shell.exec.interpreter-argument');
  },
);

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
  expect(spawned('tool', path, cwd)).toEqual({ kind: 'sh', argv: [zero, 'a'] });
});

// open/execve walk each component: `bin/..` is `node_modules`, the link's target's parent.
it('spawn reaches a path as the kernel does, `..` after a link physical', () => {
  expect(spawned('./bin/../x', '/bin')).toEqual({ kind: 'sh', argv: ['./bin/../x', 'a'] });
  expect(spawned('./x/../bin/tool', '/bin')).toEqual({ kind: 'error', code: 'ENOENT' });
});

// The resolved file runs; what the program sees is spelled as the caller wrote it (Node 24:
// `process.argv[1]` is `<cwd>/node_modules/.bin/pkg`, the user's words untouched).
it('spawn hands a node file over as spelled, the words untouched', () => {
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
  for (const [file, spelled] of <const>[
    ['pkg', 'node_modules/.bin/pkg'],
    ['./node_modules/.bin/pkg', './node_modules/.bin/pkg'],
  ])
    expect(lookup(file), file).toEqual({
      kind: 'node',
      argv: [spelled, '/p/node_modules/pkg/bin.cjs'],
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
    ['tool', 'lp:.', 'ELOOP', { kind: 'sh', argv: ['./tool'] }],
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
});
