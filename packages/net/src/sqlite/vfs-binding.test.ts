import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import initSqlJs from 'sql.js';
import { expect, it } from 'vitest';

interface VfsExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  sqlite3_vfs_find(name: number): number;
  sqlite3_vfs_register(vfs: number, makeDefault: number): number;
  sqlite3_vfs_unregister(vfs: number): number;
  sqlite3_open_v2(name: number, out: number, flags: number, vfs: number): number;
  sqlite3_errcode(db: number): number;
  sqlite3_close_v2(db: number): number;
  malloc(bytes: number): number;
  free(ptr: number): void;
}

it('registers a VFS by name without replacing the default and opens through it', async () => {
  const load = createRequire(import.meta.url);
  const wasm = readFileSync(load.resolve('@riftydev/net/sql.wasm'));
  let api!: VfsExports;
  const sql = await initSqlJs({
    instantiateWasm(imports, receive) {
      const instance = new WebAssembly.Instance(new WebAssembly.Module(wasm), imports);
      api = instance.exports as VfsExports;
      receive(instance);
      return api;
    },
  });

  // Clone SQLite's public sqlite3_vfs (v3, wasm32) under a fresh name.
  const original = api.sqlite3_vfs_find(0);
  expect(original).not.toBe(0);
  const copy = api.malloc(88 + 32);
  const name = copy + 88;
  const file = name + 8;
  const out = file + 16;
  const heap = new Uint8Array(api.memory.buffer);
  heap.copyWithin(copy, original, original + 88);
  heap.set(new TextEncoder().encode('probe\0'), name);
  heap.set(new TextEncoder().encode('test.db\0'), file);
  const words = new Uint32Array(api.memory.buffer);
  words[copy / 4 + 3] = 0; // pNext
  words[copy / 4 + 4] = name; // zName
  const open = () => {
    const rc = api.sqlite3_open_v2(file, out, 6, name); // READWRITE | CREATE
    const db = new Uint32Array(api.memory.buffer)[out / 4]!;
    expect(api.sqlite3_errcode(db)).toBe(rc);
    expect(api.sqlite3_close_v2(db)).toBe(0);
    return rc;
  };
  expect(open()).toBe(1); // no such vfs
  expect(api.sqlite3_vfs_register(copy, 0)).toBe(0);
  expect(api.sqlite3_vfs_find(name)).toBe(copy);
  expect(api.sqlite3_vfs_find(0)).toBe(original);
  expect(open()).toBe(0);
  expect(api.sqlite3_vfs_unregister(copy)).toBe(0);
  expect(api.sqlite3_vfs_find(name)).toBe(0);
  api.free(copy);

  // Independent memo for the npm binary. Its browser glue also accepts bytes in Node.
  const browser = load('sql.js/dist/sql-wasm-browser.js') as typeof initSqlJs;
  const baseline = await browser({
    wasmBinary: Uint8Array.from(readFileSync(load.resolve('sql.js/dist/sql-wasm.wasm'))).buffer,
  });
  const stock = new baseline.Database();
  const db = new sql.Database();
  const config = 'SELECT sqlite_source_id(); PRAGMA compile_options';
  expect(db.exec(config)).toEqual(stock.exec(config));
  stock.close();
  db.run('CREATE VIRTUAL TABLE docs USING fts3(body)');
  expect(db.exec("SELECT reverse('abc')")[0]?.values).toEqual([['cba']]);
  db.close();
});
