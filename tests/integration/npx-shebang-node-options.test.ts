import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { afterAll, describe, expect, it } from 'vitest';
import { buildChildExecutionPlan } from '../../packages/runtime-js/src/internal/node-entry-path.ts';
import { classifyNodeInvocation } from '../../packages/runtime-js/src/node-cli-invocation.ts';
import { Shell } from '../../packages/shell/src/index.ts';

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
  `${line}\nconsole.log('setup', globalThis.SETUP ?? false, 'argv', ...process.argv.slice(2));\n`;
const pkg = (name: string, bin: string, line: string) => {
  file(
    `node_modules/${name}/package.json`,
    JSON.stringify({ name, version: '1.0.0', bin: { [bin]: 'cli.js' } }),
  );
  file(`node_modules/${name}/cli.js`, cli(line));
  link(`node_modules/.bin/${bin}`, `../${name}/cli.js`);
};
file('package.json', '{"name":"root","private":true}');
file('setup.cjs', "globalThis.SETUP = 'require';\n");
file('setup.mjs', "globalThis.SETUP = 'import';\n");
pkg('@s/one', 'tool', '#!/usr/bin/env -S node --require ./setup.cjs');
pkg('imp', 'imp', '#!/usr/bin/env -S node --import ./setup.mjs');
pkg('plain', 'plain', '#!/usr/bin/env node');

const LINES = [
  'tool a',
  'npx tool a',
  'npx @s/one a',
  'npx --no-install tool a',
  'npx imp a',
  'npx plain a',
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

/** Node as runtime-js starts it: its own parse of the argv and plan of the entry, run by Node. */
const runNode = (argv: readonly string[], cwd: string) =>
  new Promise<[number, string, string]>((resolve) => {
    const invocation = classifyNodeInvocation(argv);
    if (invocation.kind !== 'entry') throw new Error(`no entry: ${invocation.kind}`);
    const plan = buildChildExecutionPlan(cwd, undefined, invocation.arg);
    const args = [...(invocation.execArgv ?? []), plan.entryPath!, ...invocation.scriptArgs];
    execFile(process.execPath, args, { cwd: plan.cwd, env: { PATH: P } }, (error, stdout, stderr) =>
      resolve([error ? Number(error.code) : 0, stdout, stderr]),
    );
  });

async function rifty(line: string): Promise<string> {
  const shell = new Shell({
    cwd: root,
    env,
    fileSystem: view,
    // The Workbench's execBin: the file as node's entry, no node options (execArgv []).
    execBin: async (path, args, ctx) => {
      const [code, out, err] = await runNode([path, ...args], ctx.cwd);
      ctx.stdout.write(out);
      ctx.stderr.write(err);
      return code;
    },
  });
  shell.registerCommand('node', async (argv, ctx) => {
    const [code, out, err] = await runNode(argv, ctx.cwd);
    ctx.stdout.write(out);
    ctx.stderr.write(err);
    return code;
  });
  try {
    const { exitCode, stdout, stderr } = await shell.run(line);
    return shown(exitCode, stdout, stderr);
  } finally {
    await shell.dispose();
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
