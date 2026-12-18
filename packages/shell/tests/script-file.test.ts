import { readFileSync } from 'node:fs';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { createShellChildCommands } from '../src/child-commands.ts';

const bin = '/p/node_modules/.bin/tool';

function preflight(source: string | Uint8Array, diagnostic: string) {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/p/node_modules/.bin', { recursive: true });
  fs.writeFileSync(bin, typeof source === 'string' ? new TextEncoder().encode(source) : source);
  fs.symlinkSync('tool', '/p/node_modules/.bin/linked');
  const commands = createShellChildCommands({ fileSystem: () => linkView(fs) });
  for (const file of ['tool', 'linked', './node_modules/.bin/tool']) {
    const found = commands.lookup(file, [], {
      cwd: '/p',
      env: { PATH: '/p/node_modules/.bin:/bin' },
      programs: ['node'],
    });
    expect(found.kind === 'refusal' && found.error.message, file).toContain(diagnostic);
    expect(fs.statSyncOrNull('/p/marker')).toBeNull();
  }
}

it.each([
  ['echo "$1"', 'shell.script.execute'],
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
    preflight(`${head}\necho ran > marker\n${tail}\n`, diagnostic);
});

it('a real pnpm launcher reaches the missing executor', () => {
  preflight(
    readFileSync(new URL('../../../node_modules/.bin/vitest', import.meta.url)),
    'shell.script.execute',
  );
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
