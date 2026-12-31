import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { installProcessGlobals, riftyProcess } from '@riftydev/runtime-js/builtins/process';
import { MemoryFsSync, linkView, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runNoCoiProjectCommand } from '../../packages/workbench/src/workers/no-coi-project-command.ts';
import '@riftydev/runtime-js';

/**
 * `npx` of an installed package whose program's `#!` line carries node options
 * (`env -S node --require …`), against npm 11's npx: node starts with them, as by name (D09).
 */

const NODE_DIR = dirname(process.execPath);
const P = `${NODE_DIR}:/usr/bin:/bin`;
const root = realpathSync(mkdtempSync(join(tmpdir(), 'rifty-npx-options-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const fs = new MemoryFsSync();
const view = linkView(fs);
const mk = (x: string) => {
  mkdirSync(dirname(join(root, x)), { recursive: true });
  fs.mkdirSync(dirname(join(root, x)), { recursive: true });
};
const file = (x: string, s: string) => {
  mk(x);
  writeFileSync(join(root, x), s, { mode: 0o755 });
  fs.writeFileSync(join(root, x), new TextEncoder().encode(s), 0o755);
};
const link = (x: string, t: string) => {
  mk(x);
  symlinkSync(t, join(root, x));
  view.symlinkSync(t, join(root, x));
};
const cli = (line: string) =>
  // Without COI the next command has the same globals.
  `${line}\nconsole.log('setup', globalThis.SETUP ?? false, ...process.execArgv, 'argv', ...process.argv.slice(1), require.main.filename);\ndelete globalThis.SETUP;\n`;
const pkg = (name: string, bin: string, line: string, dir = '') => {
  file(
    `${dir}node_modules/${name}/package.json`,
    JSON.stringify({ name, version: '1.0.0', bin: { [bin]: 'cli.js' } }),
  );
  file(`${dir}node_modules/${name}/cli.js`, cli(line));
  link(`${dir}node_modules/.bin/${bin}`, `../${name}/cli.js`);
};
file('package.json', '{"name":"root","private":true}');
file('setup.cjs', "globalThis.SETUP = 'require';\n");
file('setup.mjs', "globalThis.SETUP = 'import';\n");
pkg('@s/one', 'tool', '#!/usr/bin/env -S node --require ./setup.cjs');
pkg('imp', 'imp', '#!/usr/bin/env -S node --import ./setup.mjs');
pkg('plain', 'plain', '#!/usr/bin/env node');

// npm's `node` package: a native binary in `.bin`, first on the PATH npx gives the program.
file('own/package.json', '{"name":"own","private":true,"scripts":{"plain":"npx plain a"}}');
pkg('plain', 'plain', '#!/usr/bin/env node', 'own/');
pkg('split', 'split', '#!/usr/bin/env -S node', 'own/');
mk('own/node_modules/node/bin/node');
symlinkSync(process.execPath, join(root, 'own/node_modules/node/bin/node'));
const elf = new Uint8Array(4096);
elf.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
fs.writeFileSync(join(root, 'own/node_modules/node/bin/node'), elf, 0o755);
link('own/node_modules/.bin/node', '../node/bin/node');

const LINES = [
  'tool a',
  'npx tool a',
  'npx @s/one a',
  'npx --no-install tool a',
  'npx imp a',
  'npx plain a',
  'cd own && npx plain a',
  'cd own && npx split a',
  'cd own && npm run -s plain',
];

const env = { PATH: `${root}/node_modules/.bin:${P}`, HOME: root };
const shown = (code: number, stdout: string, stderr: string) => `${code} ${stdout}${stderr}`.trim();

const native = (line: string) =>
  new Promise<string>((resolve) =>
    execFile(
      '/bin/sh',
      ['-c', line],
      {
        cwd: root,
        env: { ...env, npm_config_offline: 'true', npm_config_update_notifier: 'false' },
      },
      (error, stdout, stderr) => resolve(shown(error ? Number(error.code) : 0, stdout, stderr)),
    ),
  );

// The no-COI host as shipped: its shell, npx environment and Node runtime.
const nativeProcess = Object.getOwnPropertyDescriptor(globalThis, 'process')!;
beforeAll(() => installProcessGlobals());
const HOST_ENV = { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: root };
async function rifty(line: string): Promise<string> {
  const out = { stdout: '', stderr: '' };
  setSyncMirror(fs);
  Object.defineProperty(globalThis, 'process', { configurable: true, value: riftyProcess });
  try {
    const { exitCode } = await runNoCoiProjectCommand(
      { project: { root }, command: line, cwd: root, env: HOST_ENV },
      new AbortController().signal,
      {
        fs,
        flush: async () => 'memory',
        effects: () => 'unknown',
        onOutput(chunk, stream) {
          out[stream] += chunk;
        },
      },
    );
    return shown(exitCode ?? -1, out.stdout, out.stderr);
  } finally {
    Object.defineProperty(globalThis, 'process', nativeProcess);
    resetSyncMirror();
  }
}

describe.runIf(process.platform === 'linux')('npx: node options of a #! line, as npm 11', () => {
  it.each(LINES)(
    '%s',
    async (line) => {
      const theirs = await native(line);
      expect(theirs).toMatch(/^0 setup /u);
      expect(await rifty(line)).toBe(theirs);
    },
    60_000,
  );
});
