/** A project whose program starts npm, for real Node and for a rifty with `npmImageMode: 'fallback'`. */
import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { extractNpm } from '../npm-express/oracle.ts';

/** `node call.cjs <form> <word…>`: npm as programs start it; prints what the caller got. */
const CALL = `const cp = require('node:child_process');
const [form, ...words] = process.argv.slice(2);
const done = (error, stdout, stderr) =>
  console.log(JSON.stringify({ code: error ? (error.code ?? error.signal) : 0, stdout, stderr }));
if (form === 'exec') cp.exec(['npm', ...words].join(' '), done);
if (form === 'execFile') cp.execFile('npm', words, done);
if (form === 'execpath') cp.execFile(process.execPath, [process.env.npm_execpath, ...words], done);
if (form === 'inherit')
  cp.spawn('npm', words, { stdio: 'inherit' }).on('close', (code) => console.log('code', code));
if (form === 'sync') console.log('status', cp.spawnSync('npm', words, { stdio: 'inherit' }).status);
`;

export const FILES = {
  'package.json': JSON.stringify({
    name: 'app',
    version: '1.0.0',
    scripts: { hello: 'node -p "process.argv.slice(1).join()"', fail: 'exit 3' },
  }),
  '.npmrc': 'update-notifier=false\nprogress=false\ncolor=false\n',
  'call.cjs': CALL,
};

export interface Call {
  readonly code: number | string;
  readonly stdout: string;
  readonly stderr: string;
}

/** Lines the original npm answers, so their whole output is npm's. */
export const ORIGINAL = [
  'exec pkg get name',
  'execFile pkg get name version',
  'execFile run',
  'exec --version',
  'execFile config get registry',
  'exec nope',
  'execFile run hello --silent --if-present -- a b',
  'exec run absent --if-present',
];

/** `node call.cjs <line>` on Node 24.16.0 with npm 11.21.3 as the `npm` on PATH. */
export async function onNode(lines: readonly string[]): Promise<Call[]> {
  const dir = mkdtempSync(join(tmpdir(), 'npm-fallback-'));
  try {
    extractNpm(dir);
    const [app, bin] = [join(dir, 'app'), join(dir, 'bin')];
    for (const path of [app, bin]) mkdirSync(path);
    for (const [name, text] of Object.entries(FILES)) writeFileSync(join(app, name), text);
    const npm = join(bin, 'npm');
    writeFileSync(npm, `#!/bin/sh\nexec node ${dir}/package/bin/npm-cli.js "$@"\n`);
    chmodSync(npm, 0o755);
    const node = join(process.execPath, '..');
    const env = { HOME: dir, PATH: `${bin}:${node}:/usr/bin:/bin` };
    const calls = lines.map(async (line) => {
      const args = ['call.cjs', ...line.split(' ')];
      const run = promisify(execFile)(process.execPath, args, { cwd: app, env, timeout: 30_000 });
      return JSON.parse((await run).stdout) as Call;
    });
    return await Promise.all(calls);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
