// npm 11.21.3's own Arborist (`buildIdealTree`, `loadActual`, `loadVirtual`, `Shrinkwrap`) →
// npm-client `internal/arborist/generated/`; its settings (`@npmcli/config`) and keys
// (npm-registry-fetch `auth.js`) → workbench `glue/npm-config/generated/`. Taken from the npm tarball
// the original npm runs from; upstream text is not edited, modules they do not need are left out and
// throw when reached.
// The host passes `require` (fs over its VFS, pacote over its registry client) and `process`.
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { NODE, cliMode, emit, esbuildVersion } from './node-sources.mjs';
import { npmSource } from './npm-image.mjs';
import { LINK } from './third-party-notices.mjs';

const mode = cliMode(process.argv, 'generate-npm-arborist.mjs', 'ADR-0665');
if (process.version !== NODE)
  throw new Error(`run on Node ${NODE}: its list of builtins is baked in`);
const root = fileURLToPath(new URL('../../', import.meta.url));

/** What the host gives; anything else upstream reaches for is drift. */
const HOST = new Set(['fs', 'fs/promises', 'os', 'pacote', 'url', 'util']);
/** Node's own `lib/path.js` (vendored for `generate-node-path.mjs`) and what it loads. */
const NODE_PATH = join(root, 'tools/publishing/node-path/vendor/lib');
const PATH_LOADS = {
  'internal/util': 'exports.isWindows = false; exports.getLazy = (get) => get;',
  'internal/fs/glob': "module.exports = __absent('path.matchesGlob')",
  'internal/validators': `const typed = (type) => (value, name) => {
    if (typeof value !== type || value === null)
      throw new TypeError(\`The "\${name}" argument must be of type \${type}\`);
  };
  exports.validateString = typed('string');
  exports.validateObject = typed('object');`,
};
/** `process` is the host's; lru-cache publishes to a channel nobody can subscribe to here. Arborist is
 * an emitter nobody listens to, its progress trackers wait for `done`; `lib/path.js` takes primordials.
 * Not io's: both are in what runs a program, and an install needs none (ADR-0620). */
const CONSTANT = {
  events: `module.exports = class {
    #listeners = new Map();
    on(name, listener) {
      this.#listeners.set(name, [...(this.#listeners.get(name) ?? []), listener]);
      return this;
    }
    emit(name, ...args) {
      const listeners = this.#listeners.get(name) ?? [];
      for (const listener of listeners) listener.apply(this, args);
      return listeners.length > 0;
    }
  };`,
  primordials: `const { bind, call } = Function.prototype;
  const uncurry = bind.bind(call);
  exports.FunctionPrototypeBind = uncurry(bind);
  for (const [of, { prototype }] of Object.entries({ Array, String }))
    for (const key of Object.getOwnPropertyNames(prototype))
      if (typeof prototype[key] === 'function')
        exports[of + 'Prototype' + key[0].toUpperCase() + key.slice(1)] = uncurry(prototype[key]);`,
  process: 'module.exports = process;',
  module: `exports.builtinModules = ${JSON.stringify(builtinModules)};`,
  diagnostics_channel:
    'const none = { hasSubscribers: false }; exports.channel = exports.tracingChannel = () => none;',
};
/** Left out: reaching one throws. Reify, audit and queries are not trees; a git
 * directory and a license check are asked for by name when a project needs them. glob's streams
 * are of minipass; npm asks it for lists. */
const ABSENT = new Set([
  '@npmcli/git',
  '@npmcli/metavuln-calculator',
  '@npmcli/query',
  '@npmcli/run-script',
  'bin-links',
  'cacache',
  'minipass',
  'npm-registry-fetch',
  'spdx-expression-parse',
  'ssri',
]);
const ABSENT_FILES =
  /\/@npmcli\/((?:arborist\/lib\/(?:arborist\/(?:reify|rebuild|isolated-reifier)|audit-report|query-selector-all|packument-cache|diff|script-allowed|install-scripts|unreviewed-scripts)\.js|fs\/lib\/(?:cp|move-file|with-).*))$/;

/** Beside the tree: how pacote turns a registry's answer into a manifest, and npm's CLI tells of a
 * conflict of peers and finds the workspaces a setting names. */
const ENTRY = `
exports.Arborist = require('@npmcli/arborist');
exports.optionalSet = require('@npmcli/arborist/lib/optional-set.js');
exports.calcDepFlags = require('@npmcli/arborist/lib/calc-dep-flags.js');
exports.checkPlatform = require('npm-install-checks').checkPlatform;
exports.lockKeyOrder = require('@npmcli/arborist/lib/shrinkwrap.js').keyOrder;
exports.stringifyNicely = require('json-stringify-nice');
exports.npa = require('npm-package-arg');
exports.pickManifest = require('npm-pick-manifest');
exports.PackageJson = require('@npmcli/package-json');
exports.eresolve = require('../lib/utils/explain-eresolve.js');
exports.getWorkspaces = require('../lib/utils/get-workspaces.js');`;

const CONFIG_ENTRY = `
exports.Config = require('@npmcli/config');
exports.settings = require('@npmcli/config/lib/definitions');
exports.getAuth = require('npm-registry-fetch/lib/auth.js');
Object.assign(exports, require('@npmcli/redact'));`;

/** What `@npmcli/config` loads beside `HOST`; the workspaces of a prefix are left out. */
const CONFIG_HOST = new Set(['buffer', 'fs', 'fs/promises', 'os', 'url']);
/** The caller of `getAuth` has the scope already; a stream is no value of a setting; the one semver
 * setting, `init-version`, is `npm init`'s. */
const CONFIG_CONSTANT = {
  'npm-package-arg': 'module.exports = (spec) => spec;',
  'semver/functions/valid': 'module.exports = (version) => version;',
  stream: 'exports.Stream = class {};',
};
const CONFIG_ABSENT = new Set(['@npmcli/package-json', '@npmcli/map-workspaces']);

/** npm's table of settings without its prose, as an empty environment and a pipe give it. */
function definitionsOf(modules) {
  const script = `
    const { definitions, nerfDarts, shorthands } = require('@npmcli/config/lib/definitions');
    const types = new Map(Object.entries(require('@npmcli/config/lib/type-defs.js')).map(([name, { type }]) => [type, name]));
    const code = (type) => Array.isArray(type) ? '[' + type.map(code) + ']'
      : types.has(type) ? 'T.' + types.get(type) + '.type' : JSON.stringify(type);
    // The machine's own.
    definitions['local-address'].type = [null, String];
    definitions['node-gyp'].default = undefined;
    const rows = Object.entries(definitions).map(([key, { type, default: value, deprecated, exclusive, envExport }]) =>
      JSON.stringify(key) + ':{type:' + code(type) + ',default:' + JSON.stringify(value)
      + (deprecated ? ',deprecated:' + JSON.stringify(deprecated) : '')
      + (exclusive ? ',exclusive:' + JSON.stringify(exclusive) : '')
      + (envExport ? '' : ',envExport:false') + '}');
    process.stdout.write("const T = require('@npmcli/config/lib/type-defs.js');"
      + 'module.exports = {definitions:{' + rows + '},shorthands:' + JSON.stringify(shorthands)
      + ',nerfDarts:' + JSON.stringify(nerfDarts) + '};');`;
  return execFileSync(process.execPath, ['-e', script], {
    cwd: modules,
    env: {},
    encoding: 'utf8',
  });
}

const NODE_LICENSE = { [`node@${NODE.slice(1)}`]: 'tools/publishing/node-path/vendor/LICENSE' };
const NPM_LICENSE = {
  'npm@11.21.3': 'tools/node-parity-runner/fixtures/npm/vendor/npm.LICENSE',
};

/** Every bundled package's own license, and those of the files at `own`: Node's for `lib/path.js`. */
async function licenses(packages, own) {
  const texts = [];
  for (const at of packages.sort()) {
    const { name, version, license } = JSON.parse(await readFile(`${at}/package.json`, 'utf8'));
    const file = (await readdir(at)).find((entry) => /^licen[cs]e/i.test(entry));
    const text = file === undefined ? license : (await readFile(join(at, file), 'utf8')).trim();
    if (!text) throw new Error(`${name}@${version} names no license`);
    texts.push(`${name}@${version}\n\n${text}`);
  }
  for (const [name, path] of Object.entries(own))
    texts.unshift(`${name}\n\n${(await readFile(join(root, path), 'utf8')).trim()}`);
  return `${texts.join(`\n\n${'-'.repeat(80)}\n\n`)}\n`;
}

const dir = await mkdtemp(join(tmpdir(), 'rifty-npm-arborist-'));
try {
  execFileSync('tar', ['-xzf', join(root, npmSource), '-C', dir]);
  const modules = join(dir, 'package/node_modules');
  await generate(modules, {
    out: join(root, 'packages/npm-client/src/internal/arborist/generated/'),
    file: 'arborist.js',
    label: '@npmcli/arborist',
    name: 'createNpmArborist',
    entry: ENTRY,
    host: HOST,
    constant: CONSTANT,
    absentIds: ABSENT,
    own: { ...NPM_LICENSE, ...NODE_LICENSE },
  });
  await generate(modules, {
    out: join(root, 'packages/workbench/src/glue/npm-config/generated/'),
    file: 'npm-config.js',
    label: '@npmcli/config',
    name: 'createNpmConfig',
    entry: CONFIG_ENTRY,
    host: CONFIG_HOST,
    constant: { ...CONSTANT, ...CONFIG_CONSTANT },
    absentIds: CONFIG_ABSENT,
    // Nothing of npm's own `lib/` (Artistic-2.0) is in it.
    own: NODE_LICENSE,
    replaced: { '/@npmcli/config/lib/definitions/index.js': definitionsOf(modules) },
    // Workbench has the link in this chunk alone: the ones a page starts with stay as they are.
    before: `${LINK}\nconst { Buffer } = require('buffer');\n`,
  });
} finally {
  await rm(dir, { recursive: true, force: true });
}

async function generate(modules, bundle) {
  const {
    out,
    file,
    label,
    name,
    entry,
    host,
    constant,
    absentIds,
    own,
    replaced = {},
    before = '',
  } = bundle;
  const loads = new Set();
  const result = await build({
    stdin: { contents: entry, resolveDir: modules },
    nodePaths: [modules],
    bundle: true,
    write: false,
    minify: true,
    keepNames: false,
    metafile: true,
    platform: 'neutral',
    mainFields: ['main'],
    conditions: ['require', 'node'],
    format: 'cjs',
    target: 'es2022',
    legalComments: 'none',
    // Only asks whether Arborist's own checkout is the project; no directory is called this.
    define: { __dirname: JSON.stringify('\0/lib') },
    logLevel: 'error',
    plugins: [
      {
        name: 'npm-arborist',
        setup(b) {
          const absent = (what) => ({ path: what, namespace: 'absent' });
          b.onResolve({ filter: /.*/ }, async (args) => {
            if (args.pluginData === 'inner' || args.kind === 'entry-point') return;
            const id = args.path.replace(/^node:/, '');
            if (absentIds.has(id)) return absent(id);
            if (id === 'path' || id === 'internal/constants' || id in PATH_LOADS)
              return { path: id, namespace: 'node-path' };
            if (host.has(id)) {
              loads.add(id);
              return { path: id, external: true };
            }
            if (id in constant) return { path: id, namespace: 'constant' };
            if (builtinModules.includes(id)) return absent(`node:${id}`);
            // Its main is a bundle with copies of what is here already.
            const path = id === 'glob' ? join(modules, 'glob/dist/commonjs/index.js') : args.path;
            const found = await b.resolve(path, {
              kind: args.kind,
              resolveDir: args.resolveDir,
              importer: args.importer,
              pluginData: 'inner',
            });
            const left = ABSENT_FILES.exec(found.path)?.[1];
            return left === undefined ? found : absent(left);
          });
          for (const [end, contents] of Object.entries(replaced))
            b.onLoad({ filter: new RegExp(`${end.replaceAll('.', '\\.')}$`) }, ({ path }) => ({
              contents,
              resolveDir: join(path, '..'),
            }));
          b.onLoad({ filter: /.*/, namespace: 'absent' }, ({ path }) => ({
            contents: `module.exports = __absent(${JSON.stringify(path)})`,
          }));
          b.onLoad({ filter: /.*/, namespace: 'node-path' }, async ({ path }) => ({
            contents:
              PATH_LOADS[path] ??
              `const primordials = require('primordials');\n${await readFile(join(NODE_PATH, `${path}.js`), 'utf8')}`,
          }));
          b.onLoad({ filter: /.*/, namespace: 'constant' }, ({ path }) => ({
            contents: constant[path],
          }));
        },
      },
    ],
  });
  const code = `// Generated by tools/publishing/generate-npm-arborist.mjs; do not edit.
// npm 11.21.3's bundled ${label}; esbuild ${esbuildVersion}. Licenses: LICENSE.
export default function ${name}(require, process) {
${before}const exports = {};
// A mixin that is left out changes nothing; a function that is left out throws when called.
const __absent = (what) => new Proxy((base) => base, { get: (_, key) => function () { throw new Error(\`npm's \${what} (\${String(key)}) is not in rifty's npm\`); } });
${result.outputFiles[0].text}
return exports;
}
`;
  const bytes = new Map();
  for (const [path, { bytesInOutput }] of Object.entries(
    Object.values(result.metafile.outputs)[0].inputs,
  )) {
    const at = /.*node_modules\/(?:@[^/]+\/)?[^/]+/.exec(path)?.[0];
    if (at !== undefined && bytesInOutput > 0) bytes.set(at, (bytes.get(at) ?? 0) + bytesInOutput);
  }
  const files = { [file]: code, LICENSE: await licenses([...bytes.keys()], own) };
  await emit(mode, out, files, 'npm-arborist', 'pnpm npm-arborist:generate');
  console.log(`${label} ${mode}: ${Buffer.byteLength(code)} bytes; host: ${[...loads].sort()}`);
  if (process.env.SIZES)
    console.log(
      [...bytes]
        .sort((a, b) => b[1] - a[1])
        .map(([at, size]) => `${at.split('node_modules/').pop()} ${size}`)
        .join('\n'),
    );
}
