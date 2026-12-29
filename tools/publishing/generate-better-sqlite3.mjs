// ADR-0743: the native part of better-sqlite3 13 → runtime-js `builtins/better-sqlite3/generated/better-sqlite3.wasm`.
// Its code: the package's src/ and deps/sqlite3, unedited, over `better-sqlite3/vfs.c` and emnapi's Node-API,
// by the pinned wasi-sdk. Its `rifty:lib` section: `builtins/better-sqlite3/binding.ts` with emnapi's
// JavaScript (`better-sqlite3/vendor`, pinned), by the pinned esbuild, names kept.
//   --write    the committed code with a new `rifty:lib` section (no toolchain)
//   --check    the same bytes, and nothing drifted (no toolchain)
//   --build    fetch the pinned sources and toolchain, compile, then --write
//   --rebuild  compile in a temp dir, require byte equality with the committed file
// Optional `--cache DIR` (default ~/.cache/rifty-zlib-wasm) keeps the verified downloads.
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';
import { esbuildVersion } from './node-sources.mjs';
import { customSection } from './wasm-section.mjs';
import { WASI_LIBC_LICENSE, sh, sha256, wasmToolchain } from './wasm-toolchain.mjs';

const args = process.argv.slice(2);
const mode = args[0];
const cacheAt = args.indexOf('--cache');
const cache = cacheAt === -1 ? join(homedir(), '.cache/rifty-zlib-wasm') : args[cacheAt + 1];
if (!['--write', '--check', '--build', '--rebuild'].includes(mode))
  throw new Error(
    'Usage: generate-better-sqlite3.mjs --write|--check|--build|--rebuild [--cache DIR]',
  );

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const HERE = at('./better-sqlite3/');
const SRC = at('../../packages/runtime-js/src/builtins/better-sqlite3/');
const GEN = join(SRC, 'generated');
const WASM = join(GEN, 'better-sqlite3.wasm');
const SECTION = 'rifty:lib';
const pins = JSON.parse(await readFile(join(GEN, 'sources.json'), 'utf8'));

const TARGET = ['--target=wasm32-wasip1', '-O2', '-ffunction-sections', '-fdata-sections', '-w'];
/** Not the package's: one thread, rifty's VFS, temporary tables in memory, no native extensions. */
const OWN_DEFINES = [
  '-DSQLITE_THREADSAFE=0',
  '-DSQLITE_OS_OTHER=1',
  '-DSQLITE_TEMP_STORE=3',
  '-DSQLITE_OMIT_LOAD_EXTENSION',
];
const ADDON = [
  '-std=c++20',
  '-fno-exceptions',
  '-fno-rtti',
  '-DNAPI_VERSION=10',
  '-DNAPI_DISABLE_CPP_EXCEPTIONS',
  '-DNODE_API_SWALLOW_UNTHROWABLE_EXCEPTIONS',
  '-DSQLITE_THREADSAFE=0',
];
const LINK = [
  '-mexec-model=reactor',
  '-Wl,--export=malloc,--export=free,--export=napi_register_wasm_v1',
  '-Wl,--export-if-defined=node_api_module_get_api_version_v1',
  '-Wl,--export-table,--growable-table,--allow-undefined,--gc-sections,--strip-debug',
];
const WASM_OPT = ['-O2', '--strip-debug', '--strip-producers', '--strip-target-features'];

/** The package's own defines (`deps/defines.gypi`), but the thread mode. */
const definesOf = (gypi) =>
  [...gypi.matchAll(/'([A-Z_0-9]+(?:=[^']*)?)'/g)]
    .map(([, define]) => define)
    .filter((define) => !define.startsWith('SQLITE_THREADSAFE'))
    .map((define) => `-D${define}`);

async function compile() {
  const { fetchPinned, unpackOnce, toolchain, binaryen } = wasmToolchain({
    cache,
    pins,
    label: 'better-sqlite3',
  });
  const unpack = async (pin) =>
    join(await unpackOnce(await fetchPinned(pin), pin.sha256, []), 'package');
  const [tc, opt] = [await toolchain(), await binaryen()];
  const [sqlite, emnapi, addonApi] = [
    await unpack(pins.betterSqlite3),
    await unpack(pins.emnapi),
    await unpack(pins.nodeAddonApi),
  ];
  const work = await mkdtemp(join(tmpdir(), 'better-sqlite3-'));
  try {
    // Relative paths and an empty environment: nothing of the host reaches the output.
    await cp(join(sqlite, 'src'), join(work, 'src'), { recursive: true });
    await cp(join(sqlite, 'deps/sqlite3'), join(work, 'sqlite3'), { recursive: true });
    await cp(join(emnapi, 'include/node'), join(work, 'node'), { recursive: true });
    await cp(addonApi, join(work, 'node-addon-api'), { recursive: true });
    await copyFile(join(emnapi, 'lib/wasm32-wasi/libemnapi-basic.a'), join(work, 'libemnapi.a'));
    await copyFile(join(HERE, 'vfs.c'), join(work, 'vfs.c'));
    const run = (bin, argv) =>
      sh(bin, [`--sysroot=${tc.sysroot}`, ...TARGET, ...argv], {
        cwd: work,
        env: { PATH: dirname(tc.clang) },
      });
    const defines = definesOf(await readFile(join(sqlite, 'deps/defines.gypi'), 'utf8'));
    run(tc.clang, [...defines, ...OWN_DEFINES, '-c', 'sqlite3/sqlite3.c', '-o', 'sqlite3.o']);
    run(tc.clang, ['-Isqlite3', '-c', 'vfs.c', '-o', 'vfs.o']);
    const includes = ['-Inode-addon-api', '-Inode', '-Isqlite3'];
    run(tc.clangxx, [...ADDON, ...includes, '-c', 'src/better_sqlite3.cpp', '-o', 'addon.o']);
    run(tc.clangxx, [...LINK, 'addon.o', 'sqlite3.o', 'vfs.o', 'libemnapi.a', '-o', 'linked.wasm']);
    sh(process.execPath, [opt.wasmOpt, ...WASM_OPT, 'linked.wasm', '-o', 'out.wasm'], {
      cwd: work,
      env: {},
    });
    const licence = [
      'better-sqlite3.wasm, built by tools/publishing/generate-better-sqlite3.mjs, holds:',
      `- better-sqlite3 ${pins.betterSqlite3.version} (src/):`,
      await readFile(join(sqlite, 'LICENSE'), 'utf8'),
      '- SQLite (deps/sqlite3): public domain, https://www.sqlite.org/copyright.html',
      '',
      `- emnapi ${pins.emnapi.version}:`,
      await readFile(join(HERE, 'vendor/emnapi.LICENSE'), 'utf8'),
      `- node-addon-api ${pins.nodeAddonApi.version}:`,
      await readFile(join(addonApi, 'LICENSE.md'), 'utf8'),
      '- wasi-libc and libc++ (Apache-2.0 WITH LLVM-exception), statically linked:',
      WASI_LIBC_LICENSE,
    ].join('\n');
    return {
      code: await readFile(join(work, 'out.wasm')),
      licence,
      built: {
        defines,
        flags: { target: TARGET, own: OWN_DEFINES, addon: ADDON, link: LINK, wasmOpt: WASM_OPT },
        toolchain: `${tc.version} + ${opt.version} (node ${process.version})`,
        vfs: sha256(await readFile(join(HERE, 'vfs.c'))),
      },
    };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function library() {
  const vendor = {
    'emnapi-core': 'emnapi-core.mjs',
    'emnapi-runtime': 'emnapi-runtime.mjs',
    '@emnapi/wasi-threads': 'emnapi-wasi-threads.mjs',
  };
  for (const [id, file] of Object.entries(vendor))
    if (sha256(await readFile(join(HERE, 'vendor', file))) !== pins.vendor[file])
      throw new Error(`better-sqlite3: ${id} ≠ sources.json`);
  const { outputFiles } = await esbuild({
    stdin: {
      contents:
        "import { betterSqlite3 } from './binding.ts';\nmodule.exports = betterSqlite3;\nexport {};",
      resolveDir: SRC,
    },
    logOverride: { 'commonjs-variable-in-esm': 'silent' },
    absWorkingDir: SRC,
    bundle: true,
    write: false,
    format: 'iife',
    // emnapi ends itself at the program's `beforeExit`, whose listeners may still use a database.
    define: { process: 'undefined' },
    target: 'es2022',
    // Names stay: Node's stack traces and the classes' own.
    minifySyntax: true,
    minifyWhitespace: true,
    legalComments: 'none',
    banner: { js: "'use strict';" },
    footer: { js: '//# sourceURL=node:internal/better-sqlite3' },
    plugins: [
      {
        name: 'parts',
        setup(b) {
          b.onResolve({ filter: /^(?:emnapi-|@emnapi\/)/ }, ({ path }) => ({
            path: join(HERE, 'vendor', vendor[path]),
          }));
          b.onResolve({ filter: /^@riftydev\/io$/ }, ({ path }) => ({ path, namespace: 'host' }));
          b.onLoad({ filter: /.*/, namespace: 'host' }, () => ({
            contents: 'export const { NotImplementedError } = host;',
          }));
        },
      },
    ],
  });
  return Buffer.from(outputFiles[0].text);
}

const ASSET_URL = `// Generated by tools/publishing/generate-better-sqlite3.mjs; do not edit. ADR-0640.
/** The file beside this module, or beside the bundle's file that holds it; Vite and webpack emit it. */
export const betterSqlite3Url = (): string => new URL('./better-sqlite3.wasm', import.meta.url).href;
`;
const pinOf = (bytes) => ({ bytes: bytes.length, sha256: sha256(bytes) });

let code;
let next = pins;
let licence;
if (mode === '--build' || mode === '--rebuild') {
  if (process.version !== pins.binaryen.node)
    throw new Error(`better-sqlite3 ${mode}: needs Node ${pins.binaryen.node}, wasm-opt's runtime`);
  const made = await compile();
  if (mode === '--rebuild') {
    const same = sha256(made.code) === pins.code?.sha256;
    if (!same)
      throw new Error(
        `better-sqlite3 --rebuild drift: built ${sha256(made.code)}, committed ${pins.code?.sha256}`,
      );
  }
  ({ code, licence } = made);
  next = { ...pins, build: made.built, code: pinOf(code), licence: sha256(licence) };
} else {
  code = (await readFile(WASM)).subarray(0, pins.code.bytes);
  licence = await readFile(join(GEN, 'LICENSE'), 'utf8');
  if (sha256(code) !== pins.code.sha256)
    throw new Error('better-sqlite3 drift: code ≠ sources.json');
  if (sha256(licence) !== pins.licence) throw new Error('better-sqlite3 drift: LICENSE');
  if (sha256(await readFile(join(HERE, 'vfs.c'))) !== pins.build.vfs)
    throw new Error('better-sqlite3 drift: vfs.c; run pnpm better-sqlite3:build');
}
const wasm = Buffer.concat([code, customSection(SECTION, await library())]);
next = { ...next, esbuild: esbuildVersion, wasm: pinOf(wasm) };
const files = {
  'better-sqlite3.wasm': wasm,
  'asset-url.ts': Buffer.from(ASSET_URL),
  LICENSE: Buffer.from(licence),
  'sources.json': Buffer.from(`${JSON.stringify(next, null, 2)}\n`),
};
if (mode === '--build' || mode === '--write') {
  await mkdir(GEN, { recursive: true });
  for (const [name, body] of Object.entries(files)) await writeFile(join(GEN, name), body);
} else
  for (const [name, body] of Object.entries(files))
    if (!body.equals(await readFile(join(GEN, name))))
      throw new Error(`better-sqlite3 drift: ${name}; run pnpm better-sqlite3:generate`);
console.log(
  `better-sqlite3 ${mode}: ${pins.betterSqlite3.version}, code ${code.length} + lib ${wasm.length - code.length} bytes, ${sha256(wasm)}`,
);
