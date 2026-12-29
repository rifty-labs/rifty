// Node v24.16.0's `node:test` and `node --test` (vendored, pinned) → runtime-js
// `builtins/node-test/generated/` as one on-demand file (ADR-0640; the conveyor of ADR-0574/0580). Whole:
// `test`, `test/reporters`, `internal/test_runner/*` but coverage and the rerun reporter,
// `internal/{error_serdes,priority_queue}`. Selected: `internal/{errors,util}` (`ERR_TEST_FAILURE` is no
// start's to carry). Every other id is a binding, in `packages/runtime-js/src/builtins/node-test/node-test.ts`,
// printed after them.
import { fileURLToPath } from 'node:url';
import { build as esbuild, transform } from 'esbuild';
import { bundleViolations } from '../checks/es-floor.mjs';
import { PINS as EVENTS_PINS, VENDOR as EVENTS_VENDOR } from './generate-node-events.mjs';
import { PRELUDE as INTERNALS_PRELUDE } from './generate-node-internals.mjs';
import { buildModuleSet, printNamedLoader } from './node-module-set.mjs';
import {
  NODE,
  cliMode,
  emit,
  esbuildVersion,
  nodeLicensePart,
  vendorReader,
} from './node-sources.mjs';
import { LINK } from './third-party-notices.mjs';

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
export const VENDOR = at('./node-test/vendor/');
const SRC = at('../../packages/runtime-js/src/builtins/node-test/');
export const OUT = `${SRC}generated/`;
export const PINS = {
  'lib/internal/error_serdes.js':
    'ddea3fc5a79eefd670fa1f0810efc86fa1169e3efcd8661ca26edd7666233849',
  'lib/internal/priority_queue.js':
    '5e2b5101114b24354405eda2a905af10ce23967dd7bfa34aa7fdb42dc2187338',
  'lib/internal/test_runner/assert.js':
    'b1735a595c16a11071da65b0421077aee078311db4638653d37caf46c374d8f9',
  'lib/internal/test_runner/harness.js':
    '531aa6b78a36dede97c459991a05ad6830ca513909c3c39ff1bb97a1b4932cd8',
  'lib/internal/test_runner/mock/loader.js':
    'c55296a4ee64a8cc8a6298244f04e84e31cb88a224810d78f6e9ef71619f7654',
  'lib/internal/test_runner/mock/mock.js':
    'd5aec60f7e452230363042edaead68dbf38efd30ec622bb0e5667708a796e9c2',
  'lib/internal/test_runner/mock/mock_timers.js':
    '7281cfe8b31cd015e070ed7d78b8c429501445870a67115eb5524f6a90008ae5',
  'lib/internal/test_runner/reporter/dot.js':
    'b3fc367af72e95ec57f4d4423d6555934de55124f4e21f1e2af57fdf364d5b7a',
  'lib/internal/test_runner/reporter/junit.js':
    'cc7826a200c5437ec541bd7d1db47424ad37e2f4d87d825736593b99fda85efb',
  'lib/internal/test_runner/reporter/lcov.js':
    '3347e1c043f70aba7605cbcb228ca2a0066e612de6244be65963c7fb58e89df0',
  'lib/internal/test_runner/reporter/spec.js':
    '2077200dd9130524d888fb002f96a4e2da50f1c57ab2895b1c22a34959020242',
  'lib/internal/test_runner/reporter/tap.js':
    'b01091a4d358064062ed6784170960af1a25ced8cd4ea9469c41ab4ec80ded38',
  'lib/internal/test_runner/reporter/utils.js':
    '34e3df0496d5685fcbb66bdb96292312697ff36268e5a593225e3455c0883030',
  'lib/internal/test_runner/reporter/v8-serializer.js':
    '703c91cd034964dfb41deed5e79971fe061ab154220d8a8bb5adcc9af48b06bc',
  'lib/internal/test_runner/runner.js':
    '663a5da66ce78c74b7f8931ff37f3cda93bd5f7eb7c024a367b4d3a83ddd29f1',
  'lib/internal/test_runner/snapshot.js':
    '8dd698b2ef8b6f43aca31b2317dc4cb06b7853f0fdc0e88168ee75bbbfaf8c16',
  'lib/internal/test_runner/test.js':
    '602b17dbf3643a341850f6bdcd673f07efabab74163dfcc8f61c954976211740',
  'lib/internal/test_runner/tests_stream.js':
    'dcebfdf35e622450a53de92d41dfb31e7f24f96b3dad355d8866caca39c44bd6',
  'lib/internal/test_runner/utils.js':
    'd75f3082c6b8e443677c0d591b3c5fee13a7ecba56776aed7d17bf58f83ce63c',
  'lib/test.js': '1dfce4b38cc5f8e40e549f6524ef4ba45732882c5e180916eb2da582ee99c7d0',
  'lib/test/reporters.js': 'c76d9bd0d79c0ad6206f8e78ea5ec1b33e86137157265a31e2b0577167d023a7',
};
const OWN = (id) => `lib/${id}.js` in PINS;
/**
 * Upstream inputs outside the generated set (the bindings' contract). Anything else is drift.
 * `undefined`: `require(builtinPath)`, a reporter by its name.
 */
const EXPECTED = {
  bindings: {
    undefined: [],
    assert: ['[computed]', 'fail', 'ok', 'strictEqual', 'throws'],
    async_hooks: ['AsyncResource', 'createHook', 'executionAsyncId'],
    buffer: ['Buffer'],
    child_process: ['spawn'],
    diagnostics_channel: ['tracingChannel'],
    events: ['on', 'once'],
    fs: ['createWriteStream', 'mkdirSync', 'readFileSync', 'writeFileSync'],
    'internal/abort_controller': ['AbortController', 'AbortSignal'],
    'internal/assert': [],
    'internal/assert/utils': ['innerOk'],
    'internal/buffer': ['FastBuffer'],
    'internal/console/global': ['error'],
    'internal/event_target': ['kResistStopPropagation'],
    'internal/events/abort_listener': ['addAbortListener'],
    'internal/fs/glob': ['Glob'],
    'internal/fs/utils': ['validatePath'],
    'internal/modules/cjs/loader': ['Module'],
    'internal/modules/customization_hooks': ['registerHooks'],
    'internal/modules/esm/loader': ['getOrInitializeCascadedLoader'],
    'internal/options': ['getOptionValue', 'getOptionsAsFlagsFromBinding'],
    'internal/process/pre_execution': ['loadPreloadModules'],
    'internal/process/task_queues': ['queueMicrotask'],
    'internal/process/warning': ['emitWarningSync'],
    'internal/readline/interface': ['Interface'],
    'internal/source_map/source_map_cache': ['findSourceMap'],
    'internal/streams/end-of-stream': ['finished'],
    'internal/streams/readable': [],
    'internal/streams/transform': [],
    'internal/test_runner/coverage': ['setupCoverage'],
    'internal/test_runner/reporter/rerun': ['reportReruns'],
    'internal/timers': ['TIMEOUT_MAX'],
    'internal/url': ['URL', 'URLParse', 'fileURLToPath', 'isURL', 'pathToFileURL'],
    'internal/util/colors': [
      'blue',
      'gray',
      'green',
      'red',
      'refresh',
      'reset',
      'shouldColorize',
      'white',
      'yellow',
    ],
    'internal/util/debuglog': ['debuglog'],
    'internal/util/inspect': ['inspect'],
    'internal/util/inspector': ['getInspectPort', 'isInspectorMessage', 'isUsingInspector'],
    'internal/util/types': ['isPromise', 'isRegExp'],
    'internal/v8/startup_snapshot': ['namespace'],
    'internal/validators': [
      'validateAbortSignal',
      'validateArray',
      'validateBoolean',
      'validateFunction',
      'validateInteger',
      'validateNumber',
      'validateObject',
      'validateOneOf',
      'validateString',
      'validateStringArray',
      'validateUint32',
    ],
    'internal/watch_mode/files_watcher': ['FilesWatcher'],
    os: ['availableParallelism', 'hostname'],
    path: ['dirname', 'isAbsolute', 'relative', 'resolve', 'sep'],
    'rifty/io-errors': ['kIsNodeError'],
    stream: ['PassThrough', 'compose'],
    timers: [
      'clearImmediate',
      'clearInterval',
      'clearTimeout',
      'setImmediate',
      'setInterval',
      'setTimeout',
    ],
    'timers/promises': ['scheduler', 'setImmediate', 'setInterval', 'setTimeout'],
    util: ['inspect'],
    v8: ['DefaultDeserializer', 'DefaultSerializer', 'deserialize', 'serialize'],
    vm: ['createContext', 'runInContext', 'runInNewContext'],
  },
  internalBindings: ['errors', 'types', 'util', 'uv'],
  hostGlobals: ['Infinity', 'arguments', 'undefined'],
};

const LCOV = 'internal/test_runner/reporter/lcov';
/** The one read of a builtin past ES2022 (ADR-0469), as the sort of a copy it is. */
function withoutToSorted(text) {
  const parts = text.split('file.lines.toSorted(');
  if (parts.length !== 2) throw new Error('node-test anchor drift: toSorted of lcov.js');
  return parts.join('file.lines.slice().sort(');
}

async function build() {
  const own = vendorReader(VENDOR, PINS, 'ADR-0580');
  const common = vendorReader(EVENTS_VENDOR, EVENTS_PINS, 'ADR-0580');
  const set = await buildModuleSet({
    label: 'node-test',
    // The last one is required by a name in a map: `node --test` gives it to each file's process.
    roots: [
      'test',
      'test/reporters',
      'internal/test_runner/runner',
      'internal/test_runner/reporter/v8-serializer',
    ],
    read: async (id) => {
      const text = await (OWN(id) ? own : common).vendored(`lib/${id}.js`);
      return id === LCOV ? withoutToSorted(text) : text;
    },
    isWhole: OWN,
    prelude: { 'internal/errors': INTERNALS_PRELUDE['internal/errors'], 'internal/util': '' },
    ownInternals: ['internal/errors'],
    expected: EXPECTED,
  });
  const loader = await printNamedLoader('node-test', 'createNodeTest', set);
  const body = loader.split(/^export \{[^}]*createNodeTest as default[^}]*\};\n/m);
  if (body.length !== 2) throw new Error('node-test anchor drift: the exports');
  const { outputFiles } = await esbuild({
    entryPoints: [`${SRC}node-test.ts`],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'glue',
    target: 'es2022',
    // The runtime comes from the host: an import of a value here is an error.
    packages: 'external',
    logLevel: 'error',
  });
  const { code } = await transform(
    // `Object`, what esbuild prints of: as it is when a program first asks.
    `'use strict';const { Object } = globalThis;${body.join('')}${outputFiles[0].text}module.exports = glue.openTest(createNodeTest, host);`,
    { minifyWhitespace: true, legalComments: 'none', target: 'es2022' },
  );
  if (/\b__require\b/.test(code)) throw new Error('node-test.ts imports a value');
  const past = bundleViolations('node-test.js', code);
  if (past.length > 0) throw new Error(`past ES2022:\n${past.join('\n')}`);
  return {
    ...set,
    code,
    sha: own.digest(),
    sources: { ...own.sources, ...common.sources },
    license: `${nodeLicensePart(await common.vendored('LICENSE')).trimEnd()}\n`,
  };
}

const HEAD = '// Generated by tools/publishing/generate-node-test.mjs; do not edit.';

export async function generate(mode, { out = OUT } = {}) {
  const built = await build();
  const files = {
    'node-test.js': `${HEAD}\n// Node ${NODE} lib/test.js, lib/test/reporters.js, lib/internal/{test_runner/*,error_serdes,priority_queue}.js whole, lib/internal/{errors,util}.js statements read, rifty's packages/runtime-js/src/builtins/node-test/node-test.ts; sources sha256 ${built.sha}; esbuild ${esbuildVersion} keepNames. MIT, node.LICENSE.\n${LINK}\n${built.code}//# sourceURL=node:internal/test_runner\n`,
    'asset-url.ts': `${HEAD}
/** The file beside this module, or beside the bundle's file that holds it; Vite and webpack emit it. */
export const nodeTestUrl = (): string => new URL('./node-test.js', import.meta.url).href;
`,
    'node.LICENSE': built.license,
    'sources.json': `${JSON.stringify(
      {
        node: NODE,
        esbuild: esbuildVersion,
        sha256: built.sha,
        sources: built.sources,
        modules: Object.fromEntries(built.modules.map((m) => [m.id, m.kind])),
        ...built.found,
        primordials: built.primordials,
      },
      null,
      2,
    )}\n`,
  };
  await emit(mode, out, files, 'node-test', 'pnpm node-test:generate');
  return `node-test ${mode}: Node ${NODE}, ${Buffer.byteLength(files['node-test.js'])} bytes, ${built.sha}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  console.log(await generate(cliMode(process.argv, 'generate-node-test.mjs', 'ADR-0580')));
