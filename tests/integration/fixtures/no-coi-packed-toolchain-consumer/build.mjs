import { execFileSync } from 'node:child_process';
import { copyFileSync } from 'node:fs';
import { build } from 'esbuild';
import { measureClientBundles } from './measure-bundles.mjs';

execFileSync(
  process.execPath,
  [
    '--input-type=module',
    '--eval',
    `const runtimeJs = await import('@riftydev/runtime-js');
if ('declaredGapCause' in runtimeJs) {
  throw new Error('bounded gap projection leaked from the packed runtime-js root');
}
const { createNetBuiltinOverrides } = await import('@riftydev/net/register-builtins');
const overrides = createNetBuiltinOverrides(Symbol('packed identity'));
for (const [specifier, expectedServerName] of [['node:http', 'Server'], ['node:net', 'Server']]) {
  const module = overrides.get(specifier);
  const server = module.createServer();
  if (module.createServer.name !== 'createServer' || module.Server.name !== expectedServerName || server.constructor !== module.Server || Object.getPrototypeOf(server) !== module.Server.prototype) {
    throw new Error('packed ' + specifier + ' factory/constructor identity drifted: ' + module.createServer.name + '/' + module.Server.name);
  }
}
process.exit(0);`,
  ],
  { stdio: 'inherit' },
);

await build({
  entryPoints: ['src/main.ts', 'src/worker.ts'],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'chrome148',
  outdir: 'dist',
  splitting: true,
  logLevel: 'info',
});

// The README's step for a bundler that does not emit them: the files read on first use (ADR-0640).
const files = new URL('./', import.meta.resolve('@riftydev/runtime-js'));
for (const name of [
  'zlib.wasm',
  'brotli.wasm',
  'node-crypto.wasm',
  'http-parser.wasm',
  'amaro.wasm',
  'node-assert.js',
  'node-comparisons.js',
  'node-domain.js',
  'node-members.js',
  'node-sockets.js',
  'node-websocket.js',
  'node-glob.js',
  'node-test.js',
  'vm-engine.js',
  'module-hooks.js',
  'parcel-watcher.js',
  'fs-cp.js',
  'watch-mode.js',
  'node-options.js',
  'node-source-map.js',
])
  copyFileSync(new URL(name, files), `dist/${name}`);

const report = await measureClientBundles();
// The proofs run `node:vm` on the measured workers too.
for (const name of ['generic', 'toolchain'])
  copyFileSync(new URL('vm-engine.js', files), `measure/${name}/vm-engine.js`);
// The compiler proof strips types on its own.
// Types are stripped, a syntax error is placed.
for (const name of ['amaro.wasm', 'vm-engine.js'])
  copyFileSync(new URL(name, files), `measure/eval/${name}`);
for (const row of report.rows) {
  if (!['generic', 'toolchain'].includes(row.name)) continue;
  if (row.compiler.some((path) => row.eager.includes(path))) {
    throw new Error(`${row.name} boot graph contains the TypeScript compiler`);
  }
}
console.log(JSON.stringify(report.rows.map(({ name, min, gzip }) => ({ name, min, gzip }))));
