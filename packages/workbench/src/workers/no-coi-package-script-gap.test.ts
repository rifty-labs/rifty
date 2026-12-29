import { spawnSync } from 'node:child_process';
import { installProcessGlobals } from '@riftydev/runtime-js/builtins/process';
import { MemoryFsSync, setSyncMirror } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { runNoCoiProjectCommand } from './no-coi-project-command.ts';
import { installProjectShell } from './no-coi-project-shell.ts';
import '@riftydev/runtime-js';

const NODE = process.execPath;
const GAP = "require('node:zlib').zstdDecompressSync(Buffer.from([1]));";

// ssh2's own install script, and other calls whose program is not there; the last can only be refused.
const MISSES = `const { execSync, spawnSync } = require('node:child_process');
const show = ({ pid, error, ...result }) => console.log(pid > 0, error?.code, JSON.stringify(result));
const shell = { shell: true, encoding: 'utf8' };
show(spawnSync('node-gyp-x --target=v24.16.0 rebuild', shell));
show(spawnSync('./none/node-gyp-x a', shell));
show(spawnSync('node-gyp-x', { ...shell, stdio: ['ignore', 'pipe', 'ignore'] }));
show(spawnSync('node-gyp-x', { ...shell, stdio: 'inherit' }));
try { execSync('node-gyp-x --version', { stdio: 'pipe' }) } catch (error) { console.log(error.message, error.status) }`;

const BLOCKS = `const { spawnSync } = require('node:child_process');
for (const line of ['echo a', 'cd none', 'if', 'none || true', 'none $A', 'A=1 none', 'none > f', 'node -v', 'yarn -v', 'time none', './run.bash', 'bash run.bash', 'bash none.bash'])
  try { console.log(line, spawnSync(line, { shell: true }).status) } catch (error) { console.log(line, error.feature) }
// Without PATH sh looks in its own default.
try { console.log(spawnSync('tool', { shell: true, env: {} }).status) } catch (error) { console.log('tool', error.feature) }`;

const NESTED = [['node ok.cjs', '']] as const;

/** `npm install` that runs these scripts, each with its `npm_package_optional`, as npm-client does. */
async function installWith(scripts: readonly (readonly [line: string, optional: '' | '1'])[]) {
  const nativeProcess = Object.getOwnPropertyDescriptor(globalThis, 'process');
  const fs = new MemoryFsSync();
  fs.mkdirSync('/project', { recursive: true });
  fs.loadFixture({
    '/project/package.json': '{"dependencies":{"a":"1.0.0"}}',
    '/project/gap.cjs': GAP,
    '/project/ok.cjs': "console.log('ran')",
    '/project/misses.cjs': MISSES,
    '/project/blocks.cjs': BLOCKS,
    '/usr/local/bin/tool': '#!/bin/sh\necho tool\n',
    '/project/run.bash': '#!/bin/bash\necho "${BASH_VERSION:+bash}"\n',
  });
  for (const file of ['/usr/local/bin/tool', '/project/run.bash']) fs.chmodSync(file, 0o755);
  setSyncMirror(fs);
  installProcessGlobals();
  installProjectShell();
  const exits: unknown[] = [];
  let depth = 0;
  try {
    const result = await runNoCoiProjectCommand(
      { project: { root: '/project' }, command: 'npm install', cwd: '/project', env: {} },
      new AbortController().signal,
      {
        fs,
        flush: async () => 'memory',
        effects: () => 'no',
        onOutput: () => {},
        install: async (_args, _context, _command, run) => {
          // A script's own `npm install`: a package it needs has a script that works.
          const nested = depth++ > 0;
          for (const [line, npm_package_optional] of nested ? NESTED : scripts) {
            const { code, stdout, stderr } = await run(line, {
              cwd: '/project',
              env: { npm_package_optional },
            });
            if (!nested) exits.push([code, stdout, stderr]);
          }
          return 0;
        },
      },
    );
    return { result, exits };
  } finally {
    if (nativeProcess) Object.defineProperty(globalThis, 'process', nativeProcess);
  }
}

it('a gap in the script of an optional package is that script’s failure: the install goes on', async () => {
  const { result, exits } = await installWith([
    ['node gap.cjs', '1'],
    ['node ok.cjs', ''],
  ]);
  expect(exits).toEqual([
    [1, '', expect.stringContaining('Not implemented: zlib.zstdDecompressSync')],
    [0, 'ran\n', ''],
  ]);
  expect(result).toMatchObject({ status: 'exited', exitCode: 0 });
});

it('so is a gap after an install of its own', async () => {
  const { result, exits } = await installWith([
    ['npm install && node gap.cjs', '1'],
    ['node ok.cjs', ''],
  ]);
  expect(exits).toEqual([
    [1, '', expect.stringContaining('Not implemented: zlib.zstdDecompressSync')],
    [0, 'ran\n', ''],
  ]);
  expect(result).toMatchObject({ status: 'exited', exitCode: 0 });
});

it('a synchronous child whose program is not there ends as in Node, any other is refused by name', async () => {
  const { exits } = await installWith([
    ['node misses.cjs', ''],
    ['node blocks.cjs', ''],
  ]);
  const inNode = spawnSync(NODE, ['-e', MISSES], {
    encoding: 'utf8',
  });
  expect(inNode.stdout).toContain('/bin/sh: 1: node-gyp-x: not found');
  expect(exits).toEqual([
    [0, inNode.stdout, inNode.stderr],
    [
      0,
      [
        'echo a',
        'cd none',
        'if',
        'none || true',
        'none $A',
        'A=1 none',
        'none > f',
        'node -v',
        'yarn -v',
        'time none',
        './run.bash',
        'bash run.bash',
        'bash none.bash',
        'tool',
      ]
        .map((line) => `${line} child_process.spawnSync\n`)
        .join(''),
      '',
    ],
  ]);
});

// The realm is replaced after it: last in this file.
it('one in the script of a package the project needs ends the command by name', async () => {
  const { result } = await installWith([['node gap.cjs', '']]);
  expect(result).toMatchObject({
    status: 'failed',
    exitCode: null,
    error: { name: 'NotImplementedError', feature: 'zlib.zstdDecompressSync' },
  });
});
