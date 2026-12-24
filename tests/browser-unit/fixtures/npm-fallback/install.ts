/** A program that makes a project and installs in it, as `create-…` packages do. */
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { CAPTURED, withNpm } from './scenario.ts';

/** `node make.cjs <form>`: prints, for each npm command, what its caller got and what it left. */
const MAKE = `const cp = require('node:child_process');
const fs = require('node:fs');
const [form] = process.argv.slice(2);
${CAPTURED}const npm = (words) => new Promise((resolve) => {
  const done = (error, stdout, stderr) =>
    resolve({ code: error ? (error.code ?? error.signal) : 0, stderr, said: error ? undefined : stdout !== '' });
  if (form === 'exec') cp.exec(['npm', ...words].join(' '), done);
  if (form === 'execFile') cp.execFile('npm', words, done);
  if (form === 'execSync')
    captured(() => cp.execSync(['npm', ...words].join(' '), { stdio: 'pipe', encoding: 'utf8' }), done);
  if (form === 'inherit')
    cp.spawn('npm', words, { stdio: 'inherit', shell: true }).on('close', (code) => resolve({ code }));
});
const read = (name) => { try { return JSON.parse(fs.readFileSync(name, 'utf8')); } catch { return null; } };
(async () => {
  fs.mkdirSync('made-' + form);
  process.chdir('made-' + form);
  fs.writeFileSync('package.json', JSON.stringify({ name: 'made', version: '1.0.0', dependencies: { debug: '^4.4.0' } }));
  fs.writeFileSync('main.js', "const ms = require('ms'); console.log(ms('2d'), typeof require('debug'));");
  const steps = [];
  for (const line of ['install', 'install ms', 'ci', 'uninstall debug', 'install absent-package']) {
    const got = await npm(line.split(' '));
    const program = await new Promise((resolve) =>
      cp.execFile(process.execPath, ['main.js'], (error, stdout) => resolve(error ? error.code : stdout)));
    steps.push({
      line, ...got, stderr: got.stderr && /404/.test(got.stderr) ? '404' : got.stderr,
      manifest: read('package.json'),
      lock: Object.entries(read('package-lock.json')?.packages ?? {}).map(([at, { version }]) => [at, version]),
      program,
    });
  }
  console.log('made ' + JSON.stringify(steps));
})();
`;

/** Kills an install its registry never answers, then installs again. */
const STOP = `const cp = require('node:child_process');
const fs = require('node:fs');
const [signal] = process.argv.slice(2);
fs.mkdirSync('stopped-' + signal);
process.chdir('stopped-' + signal);
fs.writeFileSync('package.json', '{"name":"stopped","version":"1.0.0"}');
const child = cp.spawn(process.execPath, [process.env.NPM_CLI ?? '/usr/local/lib/node_modules/npm/bin/npm-cli.js', 'install', 'never-answered'], { stdio: 'ignore' });
setTimeout(() => child.kill(signal), 3000);
child.on('close', async (code, by) => {
  // rifty saves the package first; a killed npm puts it back a moment later.
  const same = () => fs.readFileSync('package.json', 'utf8') === '{"name":"stopped","version":"1.0.0"}';
  for (let i = 0; i < 40 && !same(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
  const untouched = same();
  cp.exec('npm install ms', (error) => {
    const { dependencies } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
    console.log(JSON.stringify({ code, by, untouched, next: error ? error.code : 0, dependencies }));
  });
});
`;

/** The same from a process of its own: its npm is a grandchild of the line's program. */
const DEEPER = `const cp = require('node:child_process');
const fs = require('node:fs');
fs.mkdirSync('deeper');
cp.execFile(process.execPath, [require.resolve('./stop.cjs'), 'SIGKILL'], { cwd: 'deeper' }, (error, stdout, stderr) =>
  console.log(stdout + stderr));
`;

/** Of two installs their registry never answers the later is stopped: it does not wait for the first. */
const TWO = `const cp = require('node:child_process');
const fs = require('node:fs');
const start = (cwd) => {
  fs.mkdirSync(cwd);
  fs.writeFileSync(cwd + '/package.json', '{}');
  return cp.spawn('npm', ['install', 'never-answered'], { cwd, stdio: 'ignore' });
};
const first = start('first');
setTimeout(() => {
  const second = start('second');
  let at;
  setTimeout(() => { at = Date.now(); second.kill('SIGTERM'); }, 3000);
  second.on('close', (code, by) => {
    console.log(JSON.stringify({ code, by, soon: Date.now() - at < 5000, left: fs.readdirSync('second') }));
    first.kill('SIGKILL');
  });
}, 1500);
`;

/** While an install waits for its registry, a command the original npm answers; then the install is stopped. */
const BESIDE = `const cp = require('node:child_process');
const child = cp.spawn('npm', ['install', 'never-answered'], { stdio: 'ignore' });
let asked;
setTimeout(() => cp.execFile('npm', ['pkg', 'get', 'name'], (error, stdout) => {
  asked = [error ? error.code : 0, stdout];
  child.kill('SIGTERM');
}), 1500);
child.on('close', (code, by) => console.log(JSON.stringify({ code, by, asked })));
`;

/** Two installs at once, each in its directory. */
const PAIR = `const cp = require('node:child_process');
const fs = require('node:fs');
const made = ['debug', 'ms'].map((name) => new Promise((resolve) => {
  fs.mkdirSync('pair-' + name);
  const at = { cwd: 'pair-' + name };
  fs.writeFileSync(at.cwd + '/package.json', '{}');
  cp.exec('npm install ' + name, at, (error) =>
    cp.execFile(process.execPath, ['-p', 'typeof require("' + name + '")'], at, (_error, stdout) =>
      resolve([name, error ? error.code : 0, stdout, fs.readdirSync(at.cwd).sort()])));
}));
Promise.all(made).then((all) => console.log(JSON.stringify(all)));
`;

/** An install in a directory of its own inside the project's node_modules, as napi-postinstall's. */
const INNER = `const cp = require('node:child_process');
const fs = require('node:fs');
const inner = 'project/node_modules/.inner/ms-1';
fs.mkdirSync(inner, { recursive: true });
fs.writeFileSync('project/package.json', '{"name":"around","version":"1.0.0"}');
fs.writeFileSync(inner + '/package.json', '{}');
const line = 'npm install --prefix node_modules/.inner/ms-1 --loglevel=error --prefer-offline --no-audit --progress=false --cpu=wasm32 --force ms@2.1.3';
// A prefix that is not there is made, and the project around it left alone.
const fresh = cp.spawn('npm', ['install', '--prefix', 'fresh/deep', '--loglevel=error', '--no-audit', 'ms@2.1.3'], { cwd: 'project', stdio: 'ignore' });
fresh.on('close', (code) => cp.exec(line, { cwd: 'project' }, (error, stdout, stderr) => console.log(JSON.stringify({
  code: error ? error.code : 0, stderr,
  fresh: [code, fs.readdirSync('project/fresh/deep').sort(), fs.readFileSync('project/fresh/deep/package.json', 'utf8'), require('./project/fresh/deep/node_modules/ms')('2d')],
  inner: fs.readdirSync(inner).sort(), manifest: JSON.parse(fs.readFileSync(inner + '/package.json', 'utf8')),
  package: require('./' + inner + '/node_modules/ms')('2d'),
  around: [fs.readFileSync('project/package.json', 'utf8'), fs.readdirSync('project').sort(), fs.readdirSync('project/node_modules').sort()],
}))));
`;

export const FILES = {
  'package.json': JSON.stringify({
    name: 'maker',
    version: '1.0.0',
    scripts: { make: 'node make.cjs inherit' },
  }),
  '.npmrc': 'update-notifier=false\nprogress=false\ncolor=false\naudit=false\nfund=false\n',
  'beside.cjs': BESIDE,
  'inner.cjs': INNER,
  'make.cjs': MAKE,
  'pair.cjs': PAIR,
  'stop.cjs': STOP,
  'deeper.cjs': DEEPER,
  'two.cjs': TWO,
};

const registry = new URL('../../../integration/fixtures/registry/', import.meta.url);
const published = ['debug-4.4.1', 'ms-2.1.3'].map((id) => {
  const name = id.slice(0, id.lastIndexOf('-'));
  const file = name === 'ms' ? 'ms.json' : `${id}.json`;
  const { version, dependencies, dist } = JSON.parse(readFileSync(new URL(file, registry), 'utf8'));
  const { upstreamTarball: tarball, upstreamIntegrity: integrity } = dist;
  const manifest = { name, version, dependencies, dist: { tarball, integrity } };
  return {
    packument: { name, 'dist-tags': { latest: version }, versions: { [version]: manifest } },
    path: new URL(tarball).pathname,
    tarball: readFileSync(new URL(`${id}.tgz`, registry)),
  };
});

/** What the registry has at `path`; `undefined`: it does not answer. */
function answer(path: string): { status: number; json?: unknown; body?: Buffer } | undefined {
  if (path === '/never-answered') return undefined;
  for (const { packument, path: at, tarball } of published) {
    if (path === `/${packument.name}`) return { status: 200, json: packument };
    if (path === at) return { status: 200, body: tarball };
  }
  return { status: 404, json: { error: 'Not found' } };
}

export async function routeRegistry(page: Page, answers = answer): Promise<void> {
  await page.context().route('**/npm-registry/**', (route) => {
    const { pathname } = new URL(route.request().url());
    const { json, ...rest } = answers(pathname.slice(pathname.indexOf('/npm-registry') + 13)) ?? {};
    if (rest.status === undefined) return;
    return route.fulfill(json === undefined ? rest : { ...rest, json });
  });
}

/** Each line's output on Node 24.16.0 with npm 11.21.3 on PATH, over the same registry. */
export const onNode = (lines: readonly string[]): Promise<string[]> =>
  withNpm(FILES, answer, (node) =>
    Promise.all(lines.map(async (line) => (await node(line.split(' '))).stdout)),
  );

/** `make.cjs`'s last line. */
export const made = (out: string): unknown =>
  JSON.parse(
    /^made (.*)$/m.exec(out)?.[1] ?? `"nothing made: ${JSON.stringify(out).slice(1, -1)}"`,
  );
