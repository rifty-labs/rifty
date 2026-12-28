// Prototype of docs/backlog/runtime-js/no-coi-esbuild-entry-with-its-own-require.md, 2026-12-27: `lib/in-place.cjs` of the no-COI esbuild recipe.
'use strict';
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const main = require.resolve('esbuild-wasm');
const root = path.dirname(path.dirname(main));
const esbuild = load();

/** Upstream's module, its own instance: its `child_process` makes the one start in place. */
function load() {
  const own = { exports: {} };
  const view = { __proto__: childProcess, execFileSync: start };
  const given = (id) => {
    if (id === 'child_process') return view;
    if (id === 'worker_threads' && process.env.ESBUILD_WORKER_THREADS === undefined)
      throw refuse('worker_threads', 'unused');
    return require(id);
  };
  new Function(
    'exports',
    'require',
    'module',
    '__filename',
    '__dirname',
    fs.readFileSync(main, 'utf8'),
  )(own.exports, given, own, main, path.dirname(main));
  return own.exports;
}

function refuse(feature, why) {
  const detail = `esbuild-wasm@${require('esbuild-wasm/package.json').version}: ${why}; use the async form`;
  const error = new Error(`Not implemented: ${feature} (${detail})`);
  error.name = 'NotImplementedError';
  error.feature = feature;
  return error;
}

/** `node:fs` as Go calls it, answered before the call returns. */
const files = new Proxy(fs, {
  get(target, name) {
    const sync = target[`${String(name)}Sync`];
    if (typeof sync !== 'function') return target[name];
    return (...args) => {
      const done = args.pop();
      let result;
      try {
        result = sync(...args);
      } catch (error) {
        return done(error);
      }
      done(null, result);
    };
  },
});

let compiled;
function program() {
  compiled ??= {
    start: new Function(
      'globalThis',
      'setTimeout',
      'clearTimeout',
      'fs',
      'process',
      fs.readFileSync(path.join(root, 'wasm_exec.js'), 'utf8'),
    ),
    module: new WebAssembly.Module(fs.readFileSync(path.join(root, 'esbuild.wasm'))),
  };
  return compiled;
}

/** What `execFileSync('node', ['bin/esbuild', …args], { input, cwd })` gives. */
function run(feature, args, { input, cwd }) {
  const { start, module } = program();
  const output = { 1: [], 2: [] };
  let at = 0;
  let status;
  const stdio = {
    __proto__: files,
    read(fd, buffer, offset, length, position, done) {
      if (fd !== 0) return files.read(fd, buffer, offset, length, position, done);
      const part = input.subarray(at, at + length);
      buffer.set(part, offset);
      at += part.length;
      done(null, part.length);
    },
    write(fd, buffer, offset, length, position, done) {
      if (!output[fd]) return files.write(fd, buffer, offset, length, position, done);
      output[fd].push(Buffer.from(buffer.subarray(offset, offset + length)));
      done(null, length);
    },
    // Go's runtime reports a panic by it.
    writeSync(fd, buffer) {
      output[fd].push(Buffer.from(buffer));
      return buffer.length;
    },
  };
  const own = { __proto__: process, cwd: () => cwd };
  const scope = { __proto__: globalThis, crypto, performance, fs: stdio, path, process: own };
  // A timer cannot fire before this returns: a run that needs one has no exit below.
  start(
    scope,
    () => 0,
    () => {},
    stdio,
    own,
  );
  if (typeof scope.Go !== 'function') throw refuse(feature, 'its wasm_exec.js defines no Go');
  const go = new scope.Go();
  go.argv = [path.join(root, 'esbuild.wasm'), ...args];
  go.env = { TMPDIR: os.tmpdir() };
  // What `bin/esbuild` leaves of the environment.
  for (const name of ['NO_COLOR', 'NODE_PATH', 'npm_config_user_agent', 'WT_SESSION'])
    if (process.env[name] !== undefined) go.env[name] = process.env[name];
  go.exit = (code) => {
    status = code;
  };
  const { exports } = new WebAssembly.Instance(module, go.importObject);
  const instance = Object.create(WebAssembly.Instance.prototype, {
    exports: { value: exports, configurable: true },
  });
  go.run(instance).catch(() => {});
  // `run` is async: until the caller's turn ends its rest holds both, and with them the memory.
  Reflect.deleteProperty(instance, 'exports');
  for (const name of Object.keys(go)) delete go[name];
  const stderr = Buffer.concat(output[2]);
  if (stderr.length > 0) process.stderr.write(stderr);
  if (status === undefined) throw refuse(feature, 'its run waits for something');
  if (status !== 0)
    throw new Error(`Command failed: node bin/esbuild ${args.join(' ')}\n${stderr}`);
  return Buffer.concat(output[1]);
}

function start(file, argv, options) {
  const [bin, service, ...rest] = argv ?? [];
  const known =
    file === 'node' &&
    bin === path.join(root, 'bin', 'esbuild') &&
    service === `--service=${esbuild.version}` &&
    rest.length === 0 &&
    options?.input instanceof Uint8Array;
  if (!known) throw refuse('esbuild.sync', 'it starts its service in an unknown way');
  return run('esbuild.sync', [service], options);
}
module.exports = esbuild;
