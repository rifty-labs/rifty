import { readFileSync } from 'node:fs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { createShellChildCommands } from '../src/child-commands.ts';
import { Shell } from '../src/index.ts';

const cwd = '/p';
const env = { PATH: '/p/node_modules/.bin:/bin' };
const bin = '/p/node_modules/.bin/tool';

describe.each([
  ['echo "$1"', 'shell.script.execute'],
  ['if true; then echo hi', 'shell.script.syntax'],
  ['if false; then echo "$((1+2))"; fi', 'shell.script.arithmetic'],
  ['v=$(echo ok; while true; do break; done)', 'shell.script.while'],
  ['case x in y) cat <<EOF\ncontent\nEOF\n;; esac', 'shell.script.heredoc'],
])('preflight before effects in %s (%s)', (tail, diagnostic) => {
  const fs = new MemoryFsSync();
  fs.loadFixture({ [bin]: `#!/bin/sh\necho ran > marker\n${tail}\n` });
  fs.symlinkSync('tool', '/p/node_modules/.bin/linked');
  const path = './node_modules/.bin/tool';
  for (const line of [path, 'tool', 'linked', `sh ${path} arg`, `/bin/sh -- ${path}`, 'npx tool']) {
    it(line, async () => {
      const shell = new Shell({ fileSystem: fs, cwd, env });
      const result = await shell.run(line);
      expect(result.stderr).toContain(diagnostic);
      expect(result.exitCode).not.toBe(0);
      expect(result.stdout).toBe('');
      expect(fs.statSyncOrNull('/p/marker')).toBeNull();
    });
  }
  it('child lookup sees the same program', () => {
    const commands = createShellChildCommands({ fileSystem: () => fs });
    for (const [file, ...args] of [
      ['tool'],
      ['linked'],
      [path],
      ['sh', path, 'arg'],
      ['/bin/sh', '--', path],
    ] as const) {
      const found = commands.lookup(file, args, { cwd, env, programs: ['node'] });
      expect(found.kind === 'refusal' && found.error.message).toContain(diagnostic);
    }
  });
});

it('a real pnpm launcher reaches the missing executor', () => {
  const fs = new MemoryFsSync();
  const source = readFileSync(
    new URL('../../../node_modules/.bin/vitest', import.meta.url),
    'utf8',
  );
  fs.loadFixture({ [bin]: source });
  const found = createShellChildCommands({ fileSystem: () => fs }).lookup('tool', [], {
    cwd,
    env,
    programs: ['node'],
  });
  expect(found.kind === 'refusal' && found.error.message).toContain('shell.script.execute');
});

it.each(['#!/usr/bin/env sh', '#!/usr/bin/env -S sh', '#!/usr/bin/sh'])(
  'preflights %s on both bin routes',
  async (head) => {
    const fs = new MemoryFsSync();
    fs.loadFixture({ [bin]: `${head}\nif false; then trap : EXIT; fi\n` });
    const shell = new Shell({ fileSystem: fs, cwd, env });
    for (const line of ['tool', 'npx tool', 'env tool']) {
      const result = await shell.run(line);
      expect(result.stderr).toContain('shell.script.builtin');
      expect(result.stderr).toContain(`${bin}:2: trap`);
    }
  },
);

it('sh reads the requested file even when its interpreter would be absent', async () => {
  const fs = new MemoryFsSync();
  fs.loadFixture({ '/p/file': '#!/absent\necho ok\n' });
  const shell = new Shell({ fileSystem: fs, cwd, env });
  expect((await shell.run('sh file')).stderr).toContain('shell.script.execute');
  expect((await shell.run('./file')).exitCode).toBe(127);
});

it.each([0, 255])('refuses binary input with byte %d', async (byte) => {
  const fs = new MemoryFsSync();
  fs.writeFileSync('/file', new Uint8Array([byte]));
  expect((await new Shell({ fileSystem: fs }).run('sh /file')).stderr).toContain(
    'shell.script.encoding',
  );
});
