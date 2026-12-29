// Node v24.16.0's HTTP parser and the socket half of its client as one file read at first use (ADR-0705)
// → runtime-js `node-http-parser/generated/http-parser.wasm`. Its code: deps/llhttp, unedited, with
// `node-http-parser/callbacks.c`, by the pinned wasi-sdk. Its `rifty:lib` section: lib/_http_common.js
// whole and the statements of lib/_http_client.js that carry a request over a socket (the ADR-0580
// conveyor) with runtime-js `node-http-parser/{asset,binding,carry}.ts`, by the pinned esbuild.
//   --write    the committed code with a new `rifty:lib` section (no toolchain)
//   --check    the same bytes, and nothing drifted (no toolchain)
//   --build    fetch the pinned sources and toolchain, compile, then --write
//   --rebuild  compile in a temp dir, require byte equality with the committed file
// Optional `--cache DIR` (default ~/.cache/rifty-zlib-wasm) keeps the verified downloads.
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';
import { PINS as EVENTS_PINS, VENDOR as EVENTS_VENDOR, PRELUDE } from './generate-node-events.mjs';
import { PINS as HTTP_PINS, VENDOR as HTTP_VENDOR } from './generate-node-http.mjs';
import { buildModuleSet, printNamedLoader } from './node-module-set.mjs';
import { NODE, emit, esbuildVersion, nodeLicensePart, vendorReader } from './node-sources.mjs';
import { customSection } from './wasm-section.mjs';
import { WASI_LIBC_LICENSE, sh, sha256, wasmToolchain } from './wasm-toolchain.mjs';

const ADR = 'ADR-0705';
const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const HOST = at('./node-http-parser/');
const SRC = at('../../packages/runtime-js/src/node-http-parser/');
const GEN = join(SRC, 'generated');
const SECTION = 'rifty:lib';

const PINS = {
  'lib/_http_client.js': '1ee78a7b5d751d98e6bb26a83a0e0d2f4058d8d96934f89354e142b15b6b14aa',
  'lib/internal/freelist.js': '86011a0ec68a26f52a139cde807c3de703c240d5f721558b92d647562ee92af2',
};
/** Upstream inputs outside the generated set (`asset.ts` binds them). Anything else is drift. */
const EXPECTED = {
  bindings: {
    _http_incoming: [
      '_addHeaderLines',
      'httpVersion',
      'httpVersionMajor',
      'httpVersionMinor',
      'joinDuplicateHeaders',
      'method',
      'statusCode',
      'statusMessage',
      'upgrade',
      'url',
    ],
    _http_outgoing: [
      'OutgoingMessage',
      'kUniqueHeaders',
      'parseUniqueHeadersOption',
      'validateHeaderName',
      'validateHeaderValue',
    ],
    buffer: ['Buffer'],
    diagnostics_channel: ['channel'],
    'internal/assert': [],
    'internal/async_hooks': ['defaultTriggerAsyncIdScope', 'getOrSetAsyncId'],
    'internal/errors': ['ConnResetException', 'codes'],
    'internal/http': [
      'checkShouldUseProxy',
      'getNextTraceEventId',
      'isTraceHTTPEnabled',
      'kNeedDrain',
      'kOutHeaders',
      'kProxyConfig',
      'traceBegin',
      'traceEnd',
    ],
    'internal/options': ['getOptionValue'],
    'internal/perf/observe': ['hasObserver', 'startPerf', 'stopPerf'],
    'internal/util/debuglog': ['debuglog'],
    net: ['Socket'],
    'rifty/client-connection': ['emitRequestTimeout', 'kError', 'listenSocketTimeout'],
    stream: ['addAbortSignal', 'finished'],
    timers: ['setImmediate'],
  },
  internalBindings: ['http_parser'],
  hostGlobals: ['arguments', 'undefined'],
};

async function buildLib() {
  const own = vendorReader(join(HOST, 'vendor'), PINS, ADR);
  const http = vendorReader(HTTP_VENDOR, HTTP_PINS, ADR);
  const common = vendorReader(EVENTS_VENDOR, EVENTS_PINS, ADR);
  const readerOf = (path) => (path in PINS ? own : path in HTTP_PINS ? http : common);
  const set = await buildModuleSet({
    label: 'node-http-parser',
    roots: ['_http_common'],
    read: (id) => readerOf(`lib/${id}.js`).vendored(`lib/${id}.js`),
    isWhole: (id) => id === '_http_common' || id === 'internal/freelist',
    prelude: {
      _http_client:
        // The request is rifty's: its error and its timeout listener.
        "const { kError, emitRequestTimeout, listenSocketTimeout } = require('rifty/client-connection');\n" +
        // Upstream's destructuring takes the codes of the rest of the file along.
        "const { ConnResetException } = require('internal/errors');\n",
      _http_server: '',
      'internal/util': PRELUDE['internal/util'],
    },
    wants: {
      _http_client: ['_deferToConnect', 'onSocketNT', 'socketErrorListener'],
      _http_server: ['checkConnections', 'connectionListener', 'kConnections', 'kServerResponse'],
    },
    expected: EXPECTED,
  });
  return {
    text: await printNamedLoader('node-http-parser', 'createNodeHttpClient', set),
    sources: { ...own.sources, ...http.sources, ...common.sources },
    set,
    license: nodeLicensePart(await common.vendored('LICENSE')).trimEnd(),
  };
}

/** `asset.ts` and all it imports as the body of `Function('module', 'deps', body)`. */
async function bundleLib() {
  const { outputFiles } = await esbuild({
    entryPoints: [join(SRC, 'asset.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'asset',
    target: 'es2022',
    minifyWhitespace: true,
    minifySyntax: true,
    keepNames: true,
    legalComments: 'none',
    footer: { js: 'return asset.default(module, deps);\n//# sourceURL=node:_http_client' },
  });
  return outputFiles[0].contents;
}

/** The module without its trailing `rifty:lib` section, if it has one. */
function codeOf(wasm) {
  const [lib] = WebAssembly.Module.customSections(new WebAssembly.Module(wasm), SECTION);
  if (lib === undefined) return wasm;
  return wasm.subarray(0, wasm.length - customSection(SECTION, Buffer.from(lib)).length);
}

// ---- the code: only --build and --rebuild ----------------------------------------------------

const LLHTTP = ['include/llhttp.h', 'src/api.c', 'src/http.c', 'src/llhttp.c'];
const EXPORTS = [
  'malloc',
  'free',
  'llhttp_execute',
  'llhttp_finish',
  'llhttp_pause',
  'llhttp_resume',
  'llhttp_resume_after_upgrade',
  'llhttp_should_keep_alive',
  'llhttp_get_error_pos',
  'llhttp_get_error_reason',
  'llhttp_get_http_major',
  'llhttp_get_http_minor',
  'llhttp_get_method',
  'llhttp_get_status_code',
  'llhttp_get_upgrade',
];
const FLAGS = [
  '--target=wasm32-wasip1',
  '-mexec-model=reactor',
  '-Oz',
  '-DNDEBUG',
  '-ffunction-sections',
  '-fdata-sections',
  '-I.',
];
const LINK = [
  '-Wl,--no-entry',
  '-Wl,--strip-debug',
  '-Wl,--gc-sections',
  ...EXPORTS.map((name) => `-Wl,--export=${name}`),
];
const WASM_OPT = ['-Oz', '--strip-debug', '--strip-producers', '--strip-target-features'];

async function compile(pins, cache) {
  const { unpackOnce, fetchPinned, toolchain, binaryen } = wasmToolchain({
    cache,
    pins,
    label: 'node-http-parser',
  });
  const root = `node-${NODE}`;
  const [tc, opt, tree] = [
    await toolchain(),
    await binaryen(),
    await unpackOnce(await fetchPinned(pins.node), `${pins.node.sha256}-llhttp`, [
      `${root}/deps/llhttp`,
      `${root}/src/node_http_parser.cc`,
    ]),
  ];
  const node = join(tree, root);
  const work = await mkdtemp(join(tmpdir(), 'node-http-parser-'));
  try {
    const files = LLHTTP.map((path) => [path.split('/').pop(), join(node, 'deps/llhttp', path)]);
    files.push(['callbacks.c', join(HOST, 'callbacks.c')]);
    for (const [name, from] of files) await copyFile(from, join(work, name));
    const sources = files.map(([name]) => name).filter((name) => name.endsWith('.c'));
    sh(tc.clang, [`--sysroot=${tc.sysroot}`, ...FLAGS, ...sources, ...LINK, '-o', 'linked.wasm'], {
      cwd: work,
      env: { PATH: dirname(tc.clang) },
    });
    sh(process.execPath, [opt.wasmOpt, ...WASM_OPT, 'linked.wasm', '-o', 'code.wasm'], {
      cwd: work,
      env: {},
    });
    const inputs = {};
    for (const [name, from] of files) inputs[name] = sha256(await readFile(from));
    // What `binding.ts` ports: a new Node pin re-reads it.
    inputs['node_http_parser.cc'] = sha256(await readFile(join(node, 'src/node_http_parser.cc')));
    return {
      code: await readFile(join(work, 'code.wasm')),
      toolchain: `${tc.version} + ${opt.version}`,
      inputs,
      llhttp: await readFile(join(node, 'deps/llhttp/LICENSE'), 'utf8'),
    };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

// ----------------------------------------------------------------------------------------------

const args = process.argv.slice(2);
const mode = args[0];
const cacheAt = args.indexOf('--cache');
if (
  !['--write', '--check', '--build', '--rebuild'].includes(mode) ||
  args.length !== (cacheAt === -1 ? 1 : 3)
)
  throw new Error(
    'Usage: generate-node-http-parser.mjs --write|--check|--build|--rebuild [--cache DIR]',
  );
if (esbuildVersion !== '0.28.0') throw new Error(`esbuild drift: re-probe ${ADR}`);
const cache = cacheAt === -1 ? join(homedir(), '.cache/rifty-zlib-wasm') : args[cacheAt + 1];

const pins = JSON.parse(await readFile(join(GEN, 'sources.json'), 'utf8'));
const lib = await buildLib();
const write = mode === '--check' || mode === '--rebuild' ? '--check' : '--write';
const HEAD = '// Generated by tools/publishing/generate-node-http-parser.mjs; do not edit.';
await emit(
  write,
  GEN,
  {
    'node-http-client.js': `${HEAD} ${ADR}.\n// Node ${NODE} lib/{_http_common,internal/freelist}.js whole; lib/{_http_client,internal/util}.js statements read; esbuild ${esbuildVersion} keepNames. MIT, LICENSE.\n${lib.text}`,
    'node-http-client.d.ts': `${HEAD}
/** Node's builtin \`require\` over the generated set: a module's exports by Node's id. */
export default function createNodeHttpClient(
  primordials: Readonly<Record<string, unknown>>,
  internalBinding: (id: string) => unknown,
  bind: (id: string) => unknown,
  process: object,
): (id: string) => Record<string, unknown>;
`,
    'asset-url.ts': `${HEAD} ${ADR}.
/** The wasm beside this module, or beside the bundle's file that holds it; Vite and webpack emit it. */
export const httpParserAssetUrl = (): string =>
  new URL('./http-parser.wasm', import.meta.url).href;
`,
  },
  'node-http-parser',
  'pnpm node-http-parser:generate',
);

let built = pins.build;
let code;
if (mode === '--build' || mode === '--rebuild') {
  const result = await compile(pins, cache);
  code = result.code;
  built = {
    toolchain: result.toolchain,
    inputs: result.inputs,
    flags: FLAGS,
    link: LINK,
    wasmOpt: WASM_OPT,
    code: sha256(code),
  };
  if (mode === '--build')
    await writeFile(
      join(GEN, 'LICENSE'),
      [
        'http-parser.wasm: Node.js deps/llhttp, lib/_http_common.js and parts of lib/_http_client.js, built by',
        'tools/publishing/generate-node-http-parser.mjs. binding.ts ports src/node_http_parser.cc.',
        '',
        lib.license,
        '',
        '- llhttp, located at deps/llhttp, is licensed as follows:',
        '',
        result.llhttp.trimEnd(),
        '',
        '- wasi-libc, statically linked (malloc, free, memcpy, memset):',
        '',
        WASI_LIBC_LICENSE,
      ].join('\n'),
    );
} else code = codeOf(await readFile(join(GEN, 'http-parser.wasm')));
if (sha256(code) !== built.code) throw new Error('node-http-parser drift: code ≠ sources.json');
if (sha256(await readFile(join(HOST, 'callbacks.c'))) !== built.inputs['callbacks.c'])
  throw new Error('node-http-parser drift: callbacks.c changed, run --build');

const wasm = Buffer.concat([code, customSection(SECTION, await bundleLib())]);
const sources = {
  node: pins.node,
  toolchain: pins.toolchain,
  binaryen: pins.binaryen,
  build: built,
  wasm: { bytes: wasm.length, sha256: sha256(wasm) },
  licence: sha256(await readFile(join(GEN, 'LICENSE'))),
  lib: {
    esbuild: esbuildVersion,
    sources: lib.sources,
    modules: Object.fromEntries(lib.set.modules.map((module) => [module.id, module.kind])),
    ...lib.set.found,
  },
};
await emit(
  write,
  GEN,
  { 'sources.json': `${JSON.stringify(sources, null, 2)}\n` },
  'node-http-parser',
  'pnpm node-http-parser:generate',
);
const wasmFile = join(GEN, 'http-parser.wasm');
if (write === '--write') await writeFile(wasmFile, wasm);
else if (!wasm.equals(await readFile(wasmFile)))
  throw new Error('node-http-parser drift: http-parser.wasm; run pnpm node-http-parser:generate');
console.log(`node-http-parser ${mode}: Node ${NODE}, ${wasm.length} bytes, ${sha256(wasm)}`);
