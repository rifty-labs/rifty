/**
 * Prints `install-sequences.json`: what npm and pnpm (declared guests) change in a project, call by
 * call, over a tree npm made, the install record in it. Node v24.16.0 with npm 11.21.3 on PATH; pnpm
 * 11.5.2 through corepack: `node tests/integration/fixtures/trace-installs.mjs`.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Runs in the package manager and its workers, before it. */
const PRELOAD = String.raw`
const fs = require('fs'), path = require('path'), { TRACE_ROOT: root, TRACE_OUT: out } = process.env;
const append = fs.appendFileSync;
const rel = (p) => { const r = path.relative(root, path.resolve(String(p))); return r === '' ? '<project>' : r.startsWith('..') ? '<outside>' : r; };
const log = (name, ...ps) => { const r = ps.map(rel); if (r.some((x) => x !== '<outside>')) append(out, JSON.stringify([name, ...r]) + '\n'); };
for (const [of, suffix] of [[fs, ''], [fs, 'Sync'], [fs.promises, '']])
  for (const n of ['mkdir', 'rename', 'rm', 'unlink', 'rmdir', 'writeFile', 'symlink', 'utimes', 'lutimes', 'chmod', 'copyFile', 'cp', 'open']) {
    const call = of[n + suffix];
    if (typeof call !== 'function') continue;
    of[n + suffix] = function (a, b, ...rest) {
      if (n === 'symlink') log(n, b);
      else if (n === 'open') { if (typeof b === 'number' ? b & 3 : /[wa+]/.test(String(b ?? 'r'))) log('write', a); }
      else if (['rename', 'copyFile', 'cp'].includes(n)) log(n, a, b);
      else log(n, a);
      return call.call(this, a, b, ...rest);
    };
  }
`;

const root = mkdtempSync(join(tmpdir(), 'trace-installs-'));
try {
  const at = (...path) => join(root, ...path);
  const env = {
    ...process.env,
    CI: 'true',
    COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
    npm_config_cache: at('cache'),
    npm_config_userconfig: at('npmrc'),
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_update_notifier: 'false',
  };
  const run = (cwd, [command, ...args], extra = {}) =>
    execFileSync(command, args, { cwd, encoding: 'utf8', env: { ...env, ...extra } }).trim();
  writeFileSync(at('trace.cjs'), PRELOAD);
  for (const [name, version] of [
    ['pkg', '1.0.0'],
    ['pkg', '2.0.0'],
    ['extra', '1.0.0'],
  ]) {
    const dir = at(`${name}-${version}`);
    mkdirSync(dir);
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version }));
    writeFileSync(join(dir, 'index.js'), `code ${version}`);
    run(dir, ['npm', 'pack', '--pack-destination', root, '-s']);
  }
  const trace = (packages, command) => {
    const app = at('app');
    rmSync(app, { recursive: true, force: true });
    mkdirSync(app);
    writeFileSync(join(app, 'package.json'), '{"name":"app","version":"1.0.0"}');
    run(app, ['npm', 'install', '-s', ...packages.map((name) => `../${name}-1.0.0.tgz`)]);
    writeFileSync(join(app, 'node_modules/.rifty-install-stamp.json'), '{}');
    writeFileSync(at('calls'), '');
    run(app, command, {
      NODE_OPTIONS: `--require ${at('trace.cjs')}`,
      TRACE_ROOT: app,
      TRACE_OUT: at('calls'),
    });
    // Names drawn at random or by pid, one each.
    const steady = (path) =>
      path
        .replace(/node_modules\/\.(pkg|extra)-\w+/, 'node_modules/.$1-x')
        .replace(/pkg_tmp_\d+_\d+/, 'pkg_tmp')
        .replace(/(\.json|\.yaml)\.\d+/, '$1.tmp');
    return readFileSync(at('calls'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line).map(steady));
  };
  const pnpm = ['corepack', 'pnpm@11.5.2'];
  const store = ['--store-dir', at('store')];
  const both = ['pkg', 'extra'];
  console.log(
    JSON.stringify(
      {
        recordedWith: `Node ${process.version}; npm ${run(root, ['npm', '--version'])}; pnpm ${run(root, [...pnpm, '--version'])}. Mutating fs calls inside the project, in order, over a tree npm made of \`pkg\` and \`extra\` (pnpm: \`pkg\`) with the install record in it: tests/integration/fixtures/trace-installs.mjs`,
        'npm install': trace(both, ['npm', 'install', '-s']),
        'npm install --no-save pkg@2': trace(both, [
          'npm',
          'install',
          '--no-save',
          '../pkg-2.0.0.tgz',
          '-s',
        ]),
        'npm install pkg@2': trace(both, ['npm', 'install', '../pkg-2.0.0.tgz', '-s']),
        'npm rm extra': trace(both, ['npm', 'rm', 'extra', '-s']),
        'npm ci': trace(both, ['npm', 'ci', '-s']),
        'pnpm install': trace(['pkg'], [...pnpm, 'install', ...store]),
        'pnpm add pkg@2': trace(['pkg'], [...pnpm, 'add', '../pkg-2.0.0.tgz', ...store]),
      },
      null,
      1,
    ),
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
