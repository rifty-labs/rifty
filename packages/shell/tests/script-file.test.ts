import { readFileSync } from 'node:fs';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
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
