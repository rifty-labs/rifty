import { installProcessGlobals } from '@riftydev/runtime-js/builtins/process';
import { MemoryFsSync, setSyncMirror } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { runNoCoiProjectCommand } from './no-coi-project-command.ts';
import '@riftydev/runtime-js';

const GAP = "require('node:zlib').zstdDecompressSync(Buffer.from([1]));";

/** `npm install` that runs these scripts, each with its `npm_package_optional`, as npm-client does. */
async function installWith(scripts: readonly (readonly [line: string, optional: '' | '1'])[]) {
  const nativeProcess = Object.getOwnPropertyDescriptor(globalThis, 'process');
  const fs = new MemoryFsSync();
  fs.mkdirSync('/project', { recursive: true });
  fs.loadFixture({
    '/project/package.json': '{"dependencies":{"a":"1.0.0"}}',
    '/project/gap.cjs': GAP,
    '/project/ok.cjs': "console.log('ran')",
  });
  setSyncMirror(fs);
  installProcessGlobals();
  const exits: unknown[] = [];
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
          for (const [line, npm_package_optional] of scripts) {
            const { code, stdout, stderr } = await run(line, {
              cwd: '/project',
              env: { npm_package_optional },
            });
            exits.push([code, `${stdout}${stderr}`.split(' (')[0]!.trim()]);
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
    [1, 'NotImplementedError: Not implemented: zlib.zstdDecompressSync'],
    [0, 'ran'],
  ]);
  expect(result).toMatchObject({ status: 'exited', exitCode: 0 });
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
