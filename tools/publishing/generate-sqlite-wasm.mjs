// ADR-0615. Link twice to preserve the npm loader ABI while adding named SQLite C entry points.
// Linux x64, Python 3, make, unzip. The SDK, sources and compiler sysroot stay outside the tree.
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pins from './sqlite-wasm.json' with { type: 'json' };
import { sh, sha256, wasmToolchain } from './wasm-toolchain.mjs';

const [mode, cache = join(homedir(), '.cache/rifty-sqlite-wasm')] = process.argv.slice(2);
assert(['--write', '--rebuild'].includes(mode), 'expected --write or --rebuild [cache directory]');
assert.equal(`${process.platform}-${process.arch}`, 'linux-x64');
const net = fileURLToPath(new URL('../../packages/net/', import.meta.url));
const { fetchPinned, unpackOnce } = wasmToolchain({ cache: resolve(cache), pins, label: 'sql.js' });
const extra = [
  'sqlite3_vfs_find',
  'sqlite3_vfs_register',
  'sqlite3_vfs_unregister',
  'sqlite3_open_v2',
  'sqlite3_errcode',
];
const aliases = ['memory', 'sqlite3_close_v2', 'malloc', 'free'];

// emcc renumbers exports when more C functions survive linking. Restore the names expected by
// the unmodified npm loader and expose the additional API by C name. Only section 7 changes.
function publicExports(bytes, stock, extended) {
  const module = new WebAssembly.Module(bytes);
  let pos = 8;
  const read = () => {
    let n = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      const byte = bytes[pos++];
      n |= (byte & 127) << shift;
      if (byte < 128) return n;
    }
    throw Error('invalid wasm length');
  };
  function encode(n) {
    return n < 128 ? [n] : [(n & 127) | 128, ...encode(n >>> 7)];
  }
  while (pos < bytes.length && bytes[pos] !== 7) {
    pos++;
    const size = read();
    pos += size;
  }
  assert.equal(bytes[pos], 7);
  const prefix = bytes.subarray(0, ++pos);
  const size = read();
  const end = pos + size;
  assert.equal(read(), WebAssembly.Module.exports(module).length);
  const exports = [];
  const seen = new Set();
  for (const { name } of WebAssembly.Module.exports(module)) {
    const length = read();
    assert.equal(bytes.toString('utf8', pos, pos + length), name);
    pos += length;
    const kind = bytes[pos++];
    const index = read();
    const symbol = extended.get(name);
    const emit = (key) => {
      assert(key && !seen.has(key), `unexpected export ${symbol}`);
      seen.add(key);
      exports.push(...encode(key.length), ...Buffer.from(key), kind, ...encode(index));
    };
    if (!extra.includes(symbol)) emit(stock.get(symbol));
    if (extra.includes(symbol) || aliases.includes(symbol)) emit(symbol);
  }
  assert.equal(pos, end);

  for (const key of [...aliases, ...extra]) assert(seen.has(key), key);
  const section = Buffer.from([...encode(seen.size), ...exports]);
  return Buffer.concat([prefix, Buffer.from(encode(section.length)), section, bytes.subarray(end)]);
}

async function build(tmp) {
  const root = await unpackOnce(await fetchPinned(pins.emsdk), pins.emsdk.sha256, []);
  const sdk = await realpath(join(root, 'install'));
  sh('tar', ['xf', await fetchPinned(pins.sqljs), '-C', tmp, '--strip-components=1']);
  const source = 'sqlite-src/sqlite-amalgamation-3490100';
  sh('unzip', ['-q', await fetchPinned(pins.sqlite), '-d', join(tmp, 'sqlite-src')]);
  await copyFile(await fetchPinned(pins.extension), join(tmp, source, 'extension-functions.c'));
  async function link() {
    // Closure runs only on discarded JS, after wasm generation.
    sh(
      'make',
      [
        '-o',
        source, // supplied from verified pins, skip upstream downloads
        '-W',
        'src/exported_functions.json',
        'dist/sql-wasm.js',
        'EMFLAGS_OPTIMIZED=-Oz -flto --emit-minification-map names.map',
      ],
      {
        cwd: tmp,
        stdio: 'inherit',
        env: {
          PATH: `${join(sdk, 'emscripten')}:${process.env.PATH}`,
          EM_CONFIG: join(sdk, 'emscripten_config'),
          EM_NODE_JS: process.execPath,
          EMCC_CORES: '3',
          BINARYEN_CORES: '3',
          HOME: homedir(),
        },
      },
    );
    const bytes = await readFile(join(tmp, 'dist/sql-wasm.wasm'));
    const map = (await readFile(join(tmp, 'names.map'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => line.split(':'));
    return { bytes, map };
  }
  const stock = await link();
  const npm = await readFile(join(net, 'node_modules/sql.js/dist/sql-wasm.wasm'));
  // Pin both artifacts. npm's compiler sysroot differs from the SDK release.
  assert.equal(sha256(npm), pins.sqljs.npmWasm);
  assert.equal(sha256(stock.bytes), pins.sqljs.stockBuild);
  const descriptors = (bytes) => WebAssembly.Module.exports(new WebAssembly.Module(bytes));
  assert.deepEqual(descriptors(stock.bytes), descriptors(npm));
  const file = join(tmp, 'src/exported_functions.json');
  await writeFile(
    file,
    JSON.stringify([...JSON.parse(await readFile(file, 'utf8')), ...extra.map((f) => `_${f}`)]),
  );
  const extended = await link();
  const original = new Map(stock.map.map(([a, b]) => [b, a]));
  const names = new Map(extended.map);
  const bytes = publicExports(extended.bytes, original, names);
  const additions = new Set([...extra, ...aliases]);
  assert.deepEqual(
    descriptors(bytes).filter(({ name }) => !additions.has(name)),
    descriptors(npm),
  );
  const imports = (b) => WebAssembly.Module.imports(new WebAssembly.Module(b));
  assert.deepEqual(imports(bytes), imports(npm));
  for (const { name } of imports(bytes)) assert.equal(original.get(names.get(name)), name);
  return bytes;
}

const tmp = await mkdtemp(join(tmpdir(), 'rifty-sqlite-'));
try {
  const bytes = await build(tmp);
  const dest = join(net, 'vendor/sql-wasm.wasm');
  console.log(bytes.length, sha256(bytes));
  if (mode === '--write') await writeFile(dest, bytes);
  else assert.equal(sha256(bytes), sha256(await readFile(dest)));
} finally {
  await rm(tmp, { recursive: true, force: true });
}
