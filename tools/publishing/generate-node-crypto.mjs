// ADR-0630: Node v24.16.0's own crypto as one on-demand file → runtime-js
// `node-crypto/generated/node-crypto.wasm`. Its code: deps/openssl, deps/ncrypto and src/crypto/*.cc,
// unedited, over `node-crypto/node-host.{h,cc}` in place of V8, by the pinned wasi-sdk. Its
// `rifty:lib` section: lib/internal/crypto's {keys,sig,cipher,hash,…}.js and what they read (the
// ADR-0580 conveyor) with runtime-js `node-crypto/{asset,host}.ts`, by the pinned esbuild, names kept.
//   --write    the committed code with a new `rifty:lib` section (no toolchain)
//   --check    the same bytes, and nothing drifted (no toolchain)
//   --build    fetch the pinned sources and toolchain, compile, then --write
//   --rebuild  compile in a temp dir, require byte equality with the committed file
// Optional `--cache DIR` (default ~/.cache/rifty-zlib-wasm) keeps the verified downloads.
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build as esbuild } from 'esbuild';
import { PINS as EVENTS_PINS, VENDOR as EVENTS_VENDOR, PRELUDE } from './generate-node-events.mjs';
import { PRELUDE as ERRORS_PRELUDE } from './generate-node-internals.mjs';
import { INTERNALS } from './node-internals.mjs';
import { buildModuleSet, printNamedLoader } from './node-module-set.mjs';
import { NODE, emit, esbuildVersion, nodeLicensePart, vendorReader } from './node-sources.mjs';
import { customSection } from './wasm-section.mjs';
import { WASI_LIBC_LICENSE, sh, sha256, wasmToolchain } from './wasm-toolchain.mjs';

const ADR = 'ADR-0630';
const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const HOST = at('./node-crypto/');
const SRC = at('../../packages/runtime-js/src/node-crypto/');
const GEN = join(SRC, 'generated');
const SECTION = 'rifty:lib';

const PINS = {
  'lib/crypto.js': '5398618275f5d575ffe26329a80aab5920f060c58856aaccb84b995a1748bcc8',
  'lib/internal/crypto/cipher.js':
    '89fdcb80b7a19c0787e831b56cd591513e2362ac04bb12700a396e66cbc20a31',
  'lib/internal/crypto/diffiehellman.js':
    'fd40ef3eaaa5223d0e3bcbe9f34fd2b55a642ee9919165e44d9be92ec8aa8f37',
  'lib/internal/crypto/hash.js': 'e6d39c40df86b5bfea2a220bb6ce67bd350921e4b7485ac3d0f1f694456cd05d',
  'lib/internal/crypto/hashnames.js':
    'ed7278f15c582de1d17ea6e9d71fdeb2b4340dc2884a747452aa3d8af327a7b4',
  'lib/internal/crypto/hkdf.js': '910d3ea5c9ab87f23766e303f1770a8bb6e12ef9274fbf1e73bdaea994de225f',
  'lib/internal/crypto/keygen.js':
    '32fd4ead3800169cad914daa15e997df72c5a1abadfeeb29ab55a59687ba32b8',
  'lib/internal/crypto/keys.js': 'ce44b651659f0a32a75eb61255be74866aebd1f6c81a85e5c44dbc5ed3c58d70',
  'lib/internal/crypto/pbkdf2.js':
    '0ef2656fd93f394277f9f3687615b44dd5517bdd621d9c85153adbd251b4c7d9',
  'lib/internal/crypto/scrypt.js':
    'b96d20226a71aaf67379d6a070c78df6797ca801b536fdde5b4c141111cbb522',
  'lib/internal/crypto/sig.js': '27aaccaba5ebe9e5c8c5a234ca1559b099ef0d8fd12d166ce007cd9749515648',
  'lib/internal/crypto/util.js': 'b7df8cea93cfdc3ab2e168163ce2f76b7807731a5c4a5aca0c2eef80754637ec',
  'lib/internal/crypto/x509.js': '30e3aea00231361cab525fe879b08fc3149b43c286fc2cdeaf2aa8fa17868e05',
  'lib/internal/tls/common.js': 'b377f317786dbc6bf34feeac9f711e9a2a11aa34e3622a9b0eaf50a42276ec9c',
  'lib/internal/tls/secure-context.js':
    '4da48bec5ab49d164b88464dc2131de695e87971fe41366c8de7e724ed2220bb',
  'lib/internal/tls/wrap.js': '71b7c742e7200331ebd58a6c034e2da45e76ac566cc757217b7b5d3bb690cc73',
  'lib/internal/js_stream_socket.js':
    '8b212982af95f9a373b284830d9283ff919227bc7c1f5a82283656173b94afe5',
  'lib/internal/stream_base_commons.js':
    '898b8c327eb3ac6140e1be1bf6584c353625488f0ccb6f579f465974c120456d',
  'lib/internal/timers.js': '3b5e3c4fa7230bb688d9400c8726c52cdde346ff46f480a5847660c0f79d29d3',
  'lib/net.js': 'd7376eebd47838b42efbab6d77fc4eb8de2b24bab7764769a0fcfe2ab874b386',
  'lib/tls.js': 'e55394df74b790fe54c378cd05e2c45c161984948b8a0da05c1a0c1d2277839c',
  'lib/internal/streams/lazy_transform.js':
    'a2b7749bc9c31e31677907a96235a9e0b37f43bc429753e448a02ca681935b68',
};
const WHOLE = new Set([
  'internal/assert',
  'internal/crypto/cipher',
  'internal/crypto/diffiehellman',
  'internal/crypto/hash',
  'internal/crypto/hashnames',
  'internal/crypto/keys',
  'internal/crypto/sig',
  'internal/crypto/util',
  'internal/crypto/x509',
  'internal/js_stream_socket',
  'internal/stream_base_commons',
  'internal/streams/lazy_transform',
  'internal/tls/secure-context',
  'internal/tls/wrap',
  'tls',
]);
const OWN =
  /^(?:crypto$|net$|tls$|internal\/(?:crypto|streams|tls)\/|internal\/(?:js_stream_socket|stream_base_commons|timers)$)/;
/** Upstream inputs outside the generated set (`asset.ts` binds them). Anything else is drift. */
const EXPECTED = {
  bindings: {
    buffer: ['Buffer', 'kMaxLength'],
    diagnostics_channel: ['channel'],
    dns: ['ADDRCONFIG', 'lookup'],
    events: ['captureRejectionSymbol'],
    fs: ['appendFile'],
    'internal/async_hooks': ['defaultTriggerAsyncIdScope', 'newAsyncId', 'symbols'],
    'internal/buffer': ['FastBuffer'],
    // `toCryptoKey`: never past `internal/crypto/webidl`.
    'internal/crypto/aes': ['aesImportKey'],
    'internal/crypto/cfrg': ['cfrgImportKey'],
    'internal/crypto/chacha20_poly1305': ['c20pImportKey'],
    'internal/crypto/ec': ['ecImportKey'],
    'internal/crypto/mac': ['macImportKey'],
    'internal/crypto/ml_dsa': ['mlDsaImportKey'],
    'internal/crypto/ml_kem': ['mlKemImportKey'],
    'internal/crypto/rsa': ['rsaImportKey'],
    'internal/crypto/webidl': ['converters'],
    'internal/events/abort_listener': ['addAbortListener'],
    'internal/net': [
      'isIP',
      'isIPv4',
      'isIPv6',
      'kReinitializeHandle',
      'kSetKeepAlive',
      'kSetKeepAliveInitialDelay',
      'kSetNoDelay',
      'makeSyncWrite',
      'normalizedArgsSymbol',
    ],
    'internal/options': ['getAllowUnauthorized', 'getOptionValue'],
    'internal/perf/observe': ['hasObserver', 'startPerf', 'stopPerf'],
    'internal/process/task_queues': ['queueMicrotask'],
    'internal/process/warning': ['emitWarningSync'],
    'internal/util/debuglog': ['debuglog'],
    'internal/util/types': [
      'isAnyArrayBuffer',
      'isArrayBufferView',
      'isAsyncFunction',
      'isDataView',
      'isRegExp',
      'isUint8Array',
    ],
    'internal/v8/startup_snapshot': ['namespace'],
    'internal/worker/js_transferable': ['kClone', 'kDeserialize', 'markTransferMode'],
    'rifty/io-errors': ['kIsNodeError'],
    'rifty/net': ['Server'],
    'rifty/timers': ['kTimeout', 'setUnrefTimeout'],
    stream: ['Duplex', 'Transform', 'Writable'],
    string_decoder: ['StringDecoder'],
    timers: ['clearTimeout', 'setImmediate', 'setTimeout'],
    util: ['format', 'getSystemErrorName', 'inspect'],
  },
  internalBindings: [
    'cares_wrap',
    'constants',
    'crypto',
    'js_stream',
    'messaging',
    'pipe_wrap',
    'stream_wrap',
    'symbols',
    'tcp_wrap',
    'tls_wrap',
    'types',
    'uv',
  ],
  hostGlobals: ['Infinity', 'undefined'],
};

async function buildLib() {
  const own = vendorReader(join(HOST, 'vendor'), PINS, ADR);
  const common = vendorReader(EVENTS_VENDOR, EVENTS_PINS, ADR);
  const set = await buildModuleSet({
    label: 'node-crypto',
    roots: [
      'internal/crypto/cipher',
      'internal/crypto/diffiehellman',
      'internal/crypto/hash',
      'internal/crypto/keys',
      'internal/crypto/sig',
      'internal/crypto/x509',
      'tls',
    ],
    read: async (id) => {
      const text = await (OWN.test(id) ? own : common).vendored(`lib/${id}.js`);
      if (id !== 'internal/js_stream_socket') return text;
      // A write ends in a tick here, not in an immediate: Node's comes before the next bytes of any socket,
      // rifty's after some. The peer's end came first and took the stream away before this side had ended it.
      const ticked = text.replace(
        /setImmediate(?=\(\(\) => \{\s+self\.finishWrite\()/,
        'process.nextTick',
      );
      if (ticked === text)
        throw new Error('node-crypto: js_stream_socket.js ends a write otherwise');
      return ticked;
    },
    isWhole: (id) => WHOLE.has(id),
    prelude: {
      ...PRELUDE,
      ...ERRORS_PRELUDE,
      crypto: '',
      'internal/crypto/hkdf': '',
      'internal/crypto/keygen': '',
      'internal/crypto/pbkdf2': '',
      'internal/crypto/scrypt': '',
      'internal/timers': "const { kTimeout, setUnrefTimeout } = require('rifty/timers');\n",
      // `x509.toLegacyObject()` reads this one, also where there is no `net` for `tls` to stand on.
      'internal/tls/common':
        "const tls = {\n  get DEFAULT_MIN_VERSION() { return require('tls').DEFAULT_MIN_VERSION; },\n  get DEFAULT_MAX_VERSION() { return require('tls').DEFAULT_MAX_VERSION; },\n};\n",
      // The socket over a handle. The program's own `net` has the rest.
      net:
        "const { Server } = require('rifty/net');\n" +
        // An export under another name.
        'const _normalizeArgs = (args) => normalizeArgs(args);\n',
      // Declared inside upstream's `module.exports`, out of the slicer's sight (as webstreams').
      'internal/util':
        "const customInspectSymbol = primordials.SymbolFor('nodejs.util.inspect.custom');\n" +
        // Rifty's own symbol is on the wrapper a program holds (`crypto-ciphers.ts`).
        "const customPromisifyArgs = primordials.Symbol('customPromisifyArgs');\n" +
        // Of `new net.Socket({ fd })`: no descriptor here is a socket's.
        "const isWindows = false;\nconst guessHandleType = () => 'UNKNOWN';\n" +
        // Filled by a loop, which the slicer refuses: node-host.h's `enum encoding`.
        'const encodingsMap = { __proto__: null, ascii: 0, utf8: 1, base64: 2, utf16le: 3, latin1: 4, hex: 5, buffer: 6, base64url: 7 };\n',
    },
    wants: {
      crypto: [
        'createCipheriv',
        'createDecipheriv',
        'createDiffieHellman',
        'createDiffieHellmanGroup',
        'createECDH',
        'createHash',
        'createHmac',
        'createSign',
        'createVerify',
      ],
      'internal/crypto/hkdf': ['hkdf', 'hkdfSync'],
      'internal/crypto/keygen': [
        'generateKey',
        'generateKeyPair',
        'generateKeyPairSync',
        'generateKeySync',
      ],
      'internal/crypto/pbkdf2': ['pbkdf2', 'pbkdf2Sync'],
      'internal/crypto/scrypt': ['scrypt', 'scryptSync'],
      // `errors` reads it lazily (`lazyInternalUtilInspect().format`).
      'internal/util/inspect': ['format', 'inspect'],
      // `protoGetter`: the addresses and counts of a socket.
      net: ['normalizeArgs', 'protoGetter'],
    },
    expected: EXPECTED,
    // `node-crypto.wasm` is read on first use: bound to the realm's copy it would shrink, and the
    // codes only it throws would load with the runtime (~1 KB).
    ownInternals: Object.keys(INTERNALS),
  });
  return {
    text: await printNamedLoader('node-crypto', 'createNodeCryptoLib', set),
    sources: { ...own.sources, ...common.sources },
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
    // Not identifiers: V8's own messages name them (`property 'key' of 'key'`).
    minifyWhitespace: true,
    minifySyntax: true,
    keepNames: true,
    legalComments: 'none',
    // Node's frames read `node:internal/…`; one source here.
    footer: { js: 'return asset.default(module, deps);\n//# sourceURL=node:internal/crypto' },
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

const CRYPTO = [
  'bio',
  'cipher',
  'clienthello',
  'common',
  'context',
  'dh',
  'dsa',
  'ec',
  'hash',
  'hkdf',
  'hmac',
  'keygen',
  'keys',
  'ml_dsa',
  'pbkdf2',
  'rsa',
  'scrypt',
  'sig',
  'timing',
  'tls',
  'util',
  'x509',
].map((name) => `crypto_${name}.cc`);
/** What `crypto_tls.cc` reads and writes through. */
const STREAMS = ['stream_base', 'js_stream'];
const TARGET = ['--target=wasm32-wasip1', '-Oz', '-ffunction-sections', '-fdata-sections', '-w'];
const EMULATED = ['signal', 'mman', 'getpid', 'process-clocks'];
const DEFINES = [
  'OPENSSL_API_COMPAT=0x10100001L',
  'OPENSSL_BUILDING_OPENSSL',
  'OPENSSL_NO_ASM',
  'OPENSSL_NO_HW',
  'OPENSSL_NO_SOCK',
  'OPENSSL_NO_DGRAM',
  'OPENSSL_NO_UI_CONSOLE',
  'OPENSSL_NO_SECURE_MEMORY',
  'OPENSSL_NO_THREAD_POOL',
  'OPENSSL_NO_DEFAULT_THREAD_POOL',
  // TLS over a stream of bytes, no more of it.
  ...['QUIC', 'QLOG', 'SRTP', 'SRP', 'SSL_TRACE'].map((name) => `OPENSSL_NO_${name}`),
  'STATIC_LEGACY',
  'NDEBUG',
  'L_ENDIAN',
  'OPENSSLDIR="/etc/ssl"',
  'ENGINESDIR="/dev/null"',
  'MODULESDIR="/dev/null"',
  ...EMULATED.map((name) => `_WASI_EMULATED_${name.toUpperCase().replace('-', '_')}`),
];
const OPENSSL_INCLUDES = [
  'cfg',
  'cfg/include',
  'cfg/crypto',
  'cfg/providers/common/include',
  'openssl',
  'openssl/include',
  'openssl/crypto',
  'openssl/crypto/include',
  'openssl/crypto/modes',
  'openssl/crypto/ec/curve448',
  'openssl/crypto/ec/curve448/arch_32',
  'openssl/providers/common/include',
  'openssl/providers/fips/include',
  'openssl/providers/implementations/include',
];
const CXX = [
  '-std=c++20',
  '-fno-exceptions',
  '-fno-rtti',
  '-fno-strict-aliasing',
  '-DNODE_WANT_INTERNALS=1',
  '-DHAVE_OPENSSL=1',
  '-include',
  'vector', // ncrypto.cc reads std::vector through a header libc++ 22 no longer pulls in
];
const LINK = [
  '--target=wasm32-wasip1',
  '-mexec-model=reactor',
  '-Wl,--no-entry',
  '-Wl,--strip-debug',
  '-Wl,--gc-sections',
  '-Wl,--stack-first',
  '-Wl,-z,stack-size=1048576',
  ...EMULATED.map((name) => `-lwasi-emulated-${name}`),
];
const WASM_OPT = ['-Oz', '--strip-debug', '--strip-producers', '--strip-target-features'];
/** OpenSSL's generated 32-bit C configuration, minus what a single-threaded wasm module lacks. */
const CONFIG = 'deps/openssl/config/archs/linux-elf/no-asm';
const CONFIG_EDITS = [
  ['include/openssl/configuration.h', '#  define OPENSSL_THREADS', ''],
  ['include/crypto/dso_conf.h', '# define DSO_DLFCN', '# define DSO_NONE'],
  ['include/crypto/dso_conf.h', '# define HAVE_DLFCN_H', ''],
];
/** Every OpenSSL source of Node's build but its thread pool and what `DEFINES` leaves out. */
const isBuilt = (path) =>
  !/crypto\/thread\/|ssl\/(?:quic\/(?!quic_tls\.c)|rio)|tls_srp|t1_trce|bss_dgram_pair/.test(path);

async function compile(pins, cache) {
  const { unpackOnce, fetchPinned, toolchain, binaryen } = wasmToolchain({
    cache,
    pins,
    label: 'node-crypto',
  });
  const root = `node-${NODE}`;
  const [tc, opt, tree] = [
    await toolchain(),
    await binaryen(),
    await unpackOnce(
      await fetchPinned(pins.node),
      `${pins.node.sha256}-crypto`,
      ['LICENSE', 'deps/openssl', 'deps/ncrypto', 'src'].map((path) => `${root}/${path}`),
    ),
  ];
  const node = join(tree, root);
  const work = await mkdtemp(join(tmpdir(), 'node-crypto-'));
  try {
    await cp(join(node, 'deps/openssl/openssl'), join(work, 'openssl'), { recursive: true });
    await cp(join(node, CONFIG), join(work, 'cfg'), { recursive: true });
    await cp(join(node, 'deps/ncrypto'), join(work, 'ncrypto'), { recursive: true });
    await cp(join(node, 'src/crypto'), join(work, 'src/crypto'), { recursive: true });
    for (const [file, from, to] of CONFIG_EDITS) {
      const path = join(work, 'cfg', file);
      const text = await readFile(path, 'utf8');
      if (text.split(from).length !== 2) throw new Error(`node-crypto: ${file} has no '${from}'`);
      await writeFile(path, text.replace(from, to));
    }
    const host = join(work, 'host');
    await mkdir(host);
    for (const file of ['node-host.h', 'node-host.cc'])
      await cp(join(HOST, file), join(host, file));
    for (const name of STREAMS)
      await cp(join(node, `src/${name}.cc`), join(work, `src/${name}.cc`));
    for (const file of HEADERS) await cp(join(node, 'src', file), join(host, file));
    await forwards(work, host);

    const gypi = await readFile(join(work, 'cfg/openssl.gypi'), 'utf8');
    const c = [...gypi.matchAll(/'([^']+\.c)'/g)]
      .map(([, path]) => path.replace(`./${CONFIG.slice('deps/openssl/'.length)}/`, 'cfg/'))
      .filter(isBuilt);
    const defines = DEFINES.map((define) => `-D${define}`);
    const includes = (paths) => paths.map((path) => `-I${path}`);
    const jobs = [
      // An error's text names OpenSSL's file, as Node's build has it.
      ...c.map((file) => [
        tc.clang,
        file,
        [
          '-fmacro-prefix-map=openssl/=../deps/openssl/openssl/',
          ...includes(OPENSSL_INCLUDES),
          ...defines,
        ],
      ]),
      ...[
        ...CRYPTO.map((f) => `src/crypto/${f}`),
        ...STREAMS.map((name) => `src/${name}.cc`),
        'ncrypto/ncrypto.cc',
        'ncrypto/engine.cc',
        'host/node-host.cc',
      ].map((file) => [
        tc.clangxx,
        file,
        [
          ...CXX,
          ...includes(['host', 'src', 'ncrypto', 'cfg/include', 'openssl/include']),
          ...defines,
        ],
      ]),
    ];
    const run = promisify(execFile);
    const objects = jobs.map(([, file]) => `${file.replaceAll('/', '_')}.o`);
    const options = { cwd: work, env: { PATH: dirname(tc.clang) }, maxBuffer: 1e8 };
    let next = 0;
    const worker = async () => {
      for (let i = next++; i < jobs.length; i = next++) {
        const [compiler, file, flags] = jobs[i];
        await run(
          compiler,
          [`--sysroot=${tc.sysroot}`, ...TARGET, ...flags, '-c', file, '-o', objects[i]],
          options,
        );
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    // An archive for OpenSSL: the linker takes the members something reads.
    const archive = objects.slice(0, c.length);
    await writeFile(join(work, 'members'), archive.join('\n'));
    await run(join(dirname(tc.clang), 'llvm-ar'), ['rcsD', 'openssl.a', '@members'], options);
    await run(
      tc.clangxx,
      [
        `--sysroot=${tc.sysroot}`,
        ...objects.slice(c.length),
        'openssl.a',
        ...LINK,
        '-o',
        'linked.wasm',
      ],
      options,
    );
    sh(process.execPath, [opt.wasmOpt, ...WASM_OPT, 'linked.wasm', '-o', 'code.wasm'], {
      cwd: work,
      env: {},
    });
    const license = await readFile(join(node, 'LICENSE'), 'utf8');
    return {
      code: await readFile(join(work, 'code.wasm')),
      toolchain: `${tc.version} + ${opt.version}`,
      sources: { openssl: c.length, crypto: CRYPTO, streams: STREAMS },
      openssl: await readFile(join(node, 'deps/openssl/openssl/LICENSE.txt'), 'utf8'),
      ncrypto: license.match(/^- ncrypto[\s\S]*?\n {2}"""$/m)?.[0],
    };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** Node's headers the sources read as they are. */
const HEADERS = [
  'node_errors.h',
  'env_properties.h',
  'stream_base.h',
  'stream_base-inl.h',
  'js_stream.h',
];
/** Forwards that bring more than `node-host.h`. */
const FORWARDS = {
  'node_crypto.h': ['sig', 'context', 'x509', 'bio'].map((name) => `crypto/crypto_${name}.h`),
  'stream_wrap.h': ['stream_base.h'],
};
/** Every other header Node's crypto sources include is `node-host.h` under its name. */
async function forwards(work, host) {
  const dir = join(work, 'src/crypto');
  const provided = new Set(['ncrypto.h', 'math.h', 'node-host.h', 'node_root_certs.h', ...HEADERS]);
  const names = new Set();
  for (const path of [
    ...(await readdir(dir)).map((file) => join(dir, file)),
    ...STREAMS.map((name) => join(work, `src/${name}.cc`)),
    ...HEADERS.map((file) => join(host, file)),
  ])
    for (const [, name] of (await readFile(path, 'utf8')).matchAll(/^#include "([^"]+)"/gm))
      if (!name.includes('/') && !provided.has(name)) names.add(name);
  for (const name of names)
    await writeFile(
      join(host, name),
      ['node-host.h', ...(FORWARDS[name] ?? [])].map((file) => `#include "${file}"\n`).join(''),
    );
  await writeFile(join(host, 'node_root_certs.h'), ''); // None here (ADR-0739): `tls` refuses by name.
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
    'Usage: generate-node-crypto.mjs --write|--check|--build|--rebuild [--cache DIR]',
  );
if (esbuildVersion !== '0.28.0') throw new Error(`esbuild drift: re-probe ${ADR}`);
const cache = cacheAt === -1 ? join(homedir(), '.cache/rifty-zlib-wasm') : args[cacheAt + 1];

const pins = JSON.parse(await readFile(join(GEN, 'sources.json'), 'utf8'));
const wasmFile = join(GEN, 'node-crypto.wasm');
const lib = await buildLib();
const write = mode === '--check' || mode === '--rebuild' ? '--check' : '--write';
await emit(
  write,
  GEN,
  {
    'node-crypto-lib.js': `// Generated by tools/publishing/generate-node-crypto.mjs; do not edit. ${ADR}.\n// Node ${NODE} lib/internal/crypto/{cipher,diffiehellman,hash,hashnames,keys,sig,util,x509}.js, lib/internal/streams/lazy_transform.js, lib/internal/assert.js whole; lib/crypto.js, lib/internal/crypto/{hkdf,keygen,pbkdf2,scrypt}.js, lib/internal/tls/common.js, lib/internal/{errors,validators,util,util/inspect}.js statements read; esbuild ${esbuildVersion} keepNames. MIT, LICENSE.\n${lib.text}`,
    'node-crypto-lib.d.ts': `// Generated by tools/publishing/generate-node-crypto.mjs; do not edit.
/** Node's builtin \`require\` over the generated set: a module's exports by Node's id. */
export default function createNodeCryptoLib(
  primordials: Readonly<Record<string, unknown>>,
  internalBinding: (id: string) => unknown,
  bind: (id: string) => unknown,
  process: object,
): (id: string) => Record<string, unknown>;
`,
    'asset-url.ts': `// Generated by tools/publishing/generate-node-crypto.mjs; do not edit. ${ADR}.
/** The wasm beside this module, or beside the bundle's file that holds it; Vite and webpack emit it. */
export const nodeCryptoAssetUrl = (): string =>
  new URL('./node-crypto.wasm', import.meta.url).href;
`,
  },
  'node-crypto',
  'pnpm node-crypto:generate',
);

let built = pins.build;
let code;
if (mode === '--build' || mode === '--rebuild') {
  const result = await compile(pins, cache);
  code = result.code;
  built = {
    toolchain: result.toolchain,
    sources: result.sources,
    flags: TARGET,
    defines: DEFINES,
    link: LINK,
    wasmOpt: WASM_OPT,
    code: sha256(code),
  };
  if (mode === '--build') {
    if (result.ncrypto === undefined)
      result.ncrypto = '- ncrypto, located at deps/ncrypto: part of Node.js, its licence above.';
    await writeFile(
      join(GEN, 'LICENSE'),
      [
        'node-crypto.wasm: Node.js src/crypto, lib/internal/crypto and deps/{ncrypto,openssl}, built by',
        'tools/publishing/generate-node-crypto.mjs. node-host.h ports the parts of src/ they call.',
        '',
        lib.license,
        '',
        result.ncrypto,
        '',
        '- OpenSSL, located at deps/openssl, is licensed as follows:',
        '',
        result.openssl.trimEnd(),
        '',
        '- LLVM libc++ and libc++abi, statically linked: Apache License v2.0 with LLVM Exceptions.',
        '',
        '- wasi-libc, statically linked:',
        '',
        WASI_LIBC_LICENSE,
      ].join('\n'),
    );
  }
} else code = codeOf(await readFile(wasmFile));
if (sha256(code) !== built.code) throw new Error('node-crypto drift: code ≠ sources.json');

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
/** What the built OpenSSL says of itself, a C string of its own. */
const versions = code.toString('latin1').match(/(?<=\0)3\.\d+\.\d+(?=\0)/g);
if (versions?.length !== 1) throw new Error(`node-crypto: OpenSSL's version: ${versions}`);
await emit(
  write,
  GEN,
  {
    'sources.json': `${JSON.stringify(sources, null, 2)}\n`,
    'openssl-version.ts': `// Generated by tools/publishing/generate-node-crypto.mjs; do not edit. ${ADR}.
/** Read from node-crypto.wasm; the isolate guest, which has no such file, has none. */
export const OPENSSL_VERSION: string | undefined = '${versions[0]}';
`,
  },
  'node-crypto',
  'pnpm node-crypto:generate',
);
if (write === '--write') await writeFile(wasmFile, wasm);
else if (!wasm.equals(await readFile(wasmFile)))
  throw new Error('node-crypto drift: node-crypto.wasm; run pnpm node-crypto:generate');
console.log(
  `node-crypto ${mode}: Node ${NODE}, ${built.toolchain}, code ${code.length} + lib ${wasm.length - code.length} bytes, ${sources.wasm.sha256}`,
);
