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

it.each([
  ["# import('../pkg/cli.js')\nif false; then trap : EXIT; fi", 'shell.script.builtin'],
  [`#!/usr/bin/${'a'.repeat(300)}\nif true; then`, 'shell.script.syntax'],
  ['\0ELF', 'shell.script.encoding'],
  ['#!/usr/bin/env -S sh -c echo\n(((', 'shell.exec.interpreter-argument'],
  ['#!/usr/bin/env -S sh other\necho hi', 'shell.exec.interpreter-argument'],
])('selects the interpreter before dispatching %s', async (source, feature) => {
  const fs = new MemoryFsSync();
  fs.loadFixture({ [bin]: source });
  fs.symlinkSync('tool', '/p/node_modules/.bin/linked');
  const shell = new Shell({ cwd, env, fileSystem: fs });
  for (const line of ['npx tool', 'npx linked', 'tool', 'env tool']) {
    expect((await shell.run(line)).stderr, line).toContain(feature);
  }
  const result = createShellChildCommands({ fileSystem: () => fs }).lookup('tool', [], {
    cwd,
    env,
    programs: ['node'],
  });
  expect(result.kind === 'refusal' && result.error.message).toContain(feature);
});

it.each(['', 'env '])('finds %ssh in PATH order before reading its operand', async (prefix) => {
  const fs = new MemoryFsSync();
  fs.loadFixture({
    '/tools/sh': '#!/bin/sh\nwhile true; do echo hi; done',
    '/p/file': 'trap : EXIT',
  });
  const shell = new Shell({ cwd, env, fileSystem: fs });
  for (const line of ['PATH=/bin:/tools sh file', '/usr/bin/sh file', 'sh - file']) {
    expect((await shell.run(prefix + line)).stderr, line).toContain('shell.script.builtin');
  }
  expect((await shell.run(`${prefix}PATH=/tools:/bin sh file`)).stderr).toContain(
    'shell.script.while',
  );
  expect((await shell.run(`${prefix}PATH=/nowhere sh file`)).exitCode).toBe(127);
});

it('distinguishes shell options from explicit file operands', async () => {
  const fs = new MemoryFsSync();
  fs.loadFixture({ '/p/+e': 'trap : EXIT', '/p/file': 'if true; then' });
  const shell = new Shell({ cwd, env, fileSystem: fs });
  const commands = createShellChildCommands({ fileSystem: () => fs });
  for (const [args, feature] of [
    [['+e', 'file'], 'sh.invocation'],
    [['--', '+e'], 'shell.script.builtin'],
    [['-', 'file'], 'shell.script.syntax'],
  ] as const) {
    expect((await shell.run(`sh ${args.join(' ')}`)).stderr).toContain(feature);
    const result = commands.lookup('sh', args, { cwd, env, programs: ['node'] });
    expect(result.kind === 'refusal' && result.error.message).toContain(feature);
  }
});
