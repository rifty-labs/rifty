/** A project whose program starts npm, for real Node and for a rifty with `npmImageMode: 'fallback'`. */
import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { extractNpm } from '../npm-express/oracle.ts';

/** A synchronous start's answer as `exec`'s callback gets it. */
export const CAPTURED = `const captured = (start, done) => {
  let stdout;
  try {
    stdout = start();
  } catch (error) {
    return done({ code: error.status }, error.stdout, error.stderr);
  }
  done(null, stdout, '');
};
`;

/** `node call.cjs <form> <word…> [+ <form> <word…>]…`: npm as programs start it, each after the one
 * before; prints what the caller got, a line each. */
const CALL = `const cp = require('node:child_process');
const piped = { stdio: 'pipe', encoding: 'utf8' };
${CAPTURED}const call = (form, words) =>
  new Promise((resolve) => {
    const done = (error, stdout, stderr) =>
      resolve(JSON.stringify({ code: error ? (error.code ?? error.signal) : 0, stdout, stderr }));
    if (form === 'exec') cp.exec(['npm', ...words].join(' '), done);
    if (form === 'execFile') cp.execFile('npm', words, done);
    if (form === 'execpath') cp.execFile(process.execPath, [process.env.npm_execpath, ...words], done);
    if (form === 'inherit')
      cp.spawn('npm', words, { stdio: 'inherit' }).on('close', (code) => resolve('code ' + code));
    if (form === 'sync')
      resolve('status ' + cp.spawnSync('npm', words, { stdio: 'inherit' }).status);
    if (form === 'execSync') captured(() => cp.execSync(['npm', ...words].join(' '), piped), done);
    if (form === 'execFileSync') captured(() => cp.execFileSync('npm', words, piped), done);
  });
(async () => {
  for (const line of process.argv.slice(2).join(' ').split(' + ')) {
    const [form, ...words] = line.split(' ');
    console.log(await call(form, words));
  }
})();
`;

/** A server that answers with what npm told it, asked both ways. */
export const SERVER = `const cp = require('node:child_process');
const asked = { script: 'npm run hello --silent -- a', original: 'npm pkg get name', update: 'npm update' };
const ask = {
  exec: (line) => new Promise((resolve) => cp.exec(line, (error, stdout) => resolve(error ? error.code : stdout))),
  execSync: (line) => {
    try { return cp.execSync(line, { stdio: 'pipe', encoding: 'utf8' }); } catch (error) { return error.status; }
  },
};
const tell = async () => {
  const told = {};
  for (const form of ['exec', 'execSync']) {
    told[form] = {};
    for (const [name, line] of Object.entries(asked)) told[form][name] = await ask[form](line);
  }
  return JSON.stringify(told);
};
let told;
// Asked on a request: a dev server that does not listen in time has failed to start.
require('node:http')
  .createServer(async (_, response) => response.end(await (told ??= tell())))
  .listen(3000);
`;

export const FILES = {
  'package.json': JSON.stringify({
    name: 'app',
    version: '1.0.0',
    scripts: {
      hello: 'node -p "process.argv.slice(1).join()"',
      fail: 'exit 3',
      build: 'tool built',
    },
  }),
  'node_modules/tool/package.json': JSON.stringify({
    name: 'tool',
    version: '1.0.0',
    bin: 'tool.js',
  }),
  'node_modules/tool/tool.js': 'console.log(process.argv.slice(2).join());\n',
  'node_modules/.bin/tool': "#!/usr/bin/env node\nimport('../tool/tool.js');\n",
  '.npmrc':
    'update-notifier=false\nprogress=false\ncolor=false\nregistry=https://registry.example.test\n',
  'call.cjs': CALL,
};

/** COI only: what a program blocks on. */
export const ORIGINAL_SYNC = ['execSync pkg get name version', 'execFileSync run', 'execSync nope'];

export interface Call {
  readonly code: number | string;
  readonly stdout: string;
  readonly stderr: string;
}

/** rifty's npm, with npm's output: the script's program is a bin of the project. */
export const PROJECT_BIN = 'exec run build --silent -- a';

/** Lines the original npm answers, so their whole output is npm's. */
export const ORIGINAL = [
  'exec pkg get name',
  'execFile pkg get name version',
  'execFile run',
  'exec --version',
  // Next asks so; `.npmrc` goes before the registry rifty is connected to.
  'execFile config get registry --no-workspaces',
  'execFile config get registry --global',
  'exec nope',
  'execFile run hello --silent --if-present -- a b',
  'exec run absent --if-present',
];

type Answer = { status: number; json?: unknown; body?: Buffer } | undefined;

/** Node 24.16.0 with npm 11.21.3 as the `npm` on PATH, in a project of `files`. */
export async function withNpm<T>(
  files: Readonly<Record<string, string>>,
  registry: ((path: string) => Answer) | undefined,
  use: (node: (args: readonly string[]) => Promise<{ stdout: string }>) => Promise<T>,
  /** `npm install -g` there: a prefix of its own, never this machine's Node. */
  own = false,
): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'npm-fallback-'));
  const server = createServer((request, response) => {
    const { origin } = new URL(`http://${request.headers.host}`);
    const answer = registry?.(decodeURIComponent(request.url ?? '/'));
    if (answer === undefined) return;
    response.statusCode = answer.status;
    if (answer.body) response.end(answer.body);
    else
      response.end(
        JSON.stringify(answer.json).replace(/"tarball":"https:\/\/[^/]+/g, `"tarball":"${origin}`),
      );
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    extractNpm(dir);
    const [app, bin] = [join(dir, 'app'), join(dir, 'bin')];
    for (const path of [app, bin]) mkdirSync(path);
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(app, name)), { recursive: true });
      writeFileSync(join(app, name), text, { mode: 0o755 });
    }
    const npm = join(bin, 'npm');
    const cli = `${dir}/package/bin/npm-cli.js`;
    writeFileSync(npm, `#!/bin/sh\nexec node ${cli} "$@"\n`);
    chmodSync(npm, 0o755);
    const env = {
      HOME: dir,
      NPM_CLI: cli,
      PATH: `${own ? `${dir}/global/bin:` : ''}${bin}:${join(process.execPath, '..')}:/usr/bin:/bin`,
      ...(own && { npm_config_prefix: `${dir}/global` }),
      ...(registry && {
        npm_config_registry: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
      }),
    };
    return await use((args) =>
      promisify(execFile)(process.execPath, args, { cwd: app, env, timeout: 60_000 }),
    );
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** `node call.cjs <line>` there. */
export const onNode = (lines: readonly string[]): Promise<Call[]> =>
  withNpm(FILES, undefined, (node) =>
    Promise.all(
      lines.map(
        async (line) => JSON.parse((await node(['call.cjs', ...line.split(' ')])).stdout) as Call,
      ),
    ),
  );
