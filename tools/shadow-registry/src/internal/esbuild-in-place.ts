/**
 * esbuild's `transformSync` and the other `*Sync` calls in a no-COI project (ADR-0539 §6).
 *
 * Upstream answers them by a Worker it waits for, or, under `ESBUILD_WORKER_THREADS=0`, by
 * `execFileSync` of its own `bin/esbuild --service`. Nothing can wait without cross-origin isolation.
 * That run is given its whole input at once, though, and with files that answer at once Go goes on
 * to its exit inside one call of the WebAssembly. So the second way is taken, and the run upstream
 * asks for is made here: its `wasm_exec.js`, its `esbuild.wasm`, its arguments.
 */
export const ESBUILD_IN_PLACE = `'use strict';
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROUTE = 'ESBUILD_WORKER_THREADS';
const root = path.dirname(require.resolve('esbuild-wasm/package.json'));
const esbuild = load();

function load() {
  // Read once, at load. A value the program set is its own choice.
  if (process.env[ROUTE] !== undefined) return require('esbuild-wasm');
  process.env[ROUTE] = '0';
  try {
    return require('esbuild-wasm');
  } finally {
    delete process.env[ROUTE];
  }
}

function refuse(feature, why) {
  const detail = \`esbuild-wasm@\${esbuild.version}: \${why}; use the async form\`;
  const error = new Error(\`Not implemented: \${feature} (\${detail})\`);
  error.name = 'NotImplementedError';
  error.feature = feature;
  return error;
}

/** \`node:fs\` as Go calls it, answered before the call returns. */
const files = new Proxy(fs, {
  get(target, name) {
    const sync = target[\`\${String(name)}Sync\`];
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

/** What \`execFileSync('node', ['bin/esbuild', …args], { input, cwd })\` gives. */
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
  start(scope, () => 0, () => {}, stdio, own);
  if (typeof scope.Go !== 'function') throw refuse(feature, 'its wasm_exec.js defines no Go');
  const go = new scope.Go();
  go.argv = [path.join(root, 'esbuild.wasm'), ...args];
  go.env = { TMPDIR: os.tmpdir() };
  // What \`bin/esbuild\` leaves of the environment.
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
  // \`run\` is async: until the caller's turn ends its rest holds both, and with them the memory.
  delete instance.exports;
  for (const name of Object.keys(go)) delete go[name];
  const stderr = Buffer.concat(output[2]);
  if (stderr.length > 0) process.stderr.write(stderr);
  if (status === undefined) throw refuse(feature, 'its run waits for something');
  if (status !== 0) throw new Error(\`Command failed: node bin/esbuild \${args.join(' ')}\\n\${stderr}\`);
  if (output[1].length === 0) throw refuse(feature, 'its run gives no answer');
  return Buffer.concat(output[1]);
}

function inPlace(name) {
  const feature = \`esbuild.\${name}\`;
  const upstream = esbuild[name];
  return (...args) => {
    const { execFileSync } = childProcess;
    // Only while upstream's own call runs, and only for the start it is known to make.
    childProcess.execFileSync = (file, argv, options) => {
      const [bin, service, ...rest] = argv ?? [];
      const known =
        file === 'node' &&
        bin === path.join(root, 'bin', 'esbuild') &&
        service === \`--service=\${esbuild.version}\` &&
        rest.length === 0 &&
        options?.input instanceof Uint8Array;
      if (!known) throw refuse(feature, 'it starts its service in an unknown way');
      return run(feature, [service], options);
    };
    try {
      return upstream(...args);
    } finally {
      childProcess.execFileSync = execFileSync;
    }
  };
}

const facade = {};
const own = { default: { value: facade, enumerable: true } };
for (const name of ['transformSync', 'formatMessagesSync', 'analyzeMetafileSync'])
  if (name in esbuild) own[name] = { value: inPlace(name), enumerable: true };
module.exports = Object.defineProperties(facade, {
  ...Object.getOwnPropertyDescriptors(esbuild),
  ...own,
});
`;
