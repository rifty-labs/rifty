/** The binding `better-sqlite3` loads (ADR-0743): `better-sqlite3.wasm`, read at the first load (ADR-0640). */
import { NotImplementedError } from '@riftydev/io';
import {
  type AssetFile,
  atLoad,
  loadAsset,
  runScript,
  wasmLibrary,
} from '../../internal/asset-file.ts';
import type { betterSqlite3 } from './binding.ts';
import { type SqliteFileHost, sqliteFiles } from './file-host.ts';
import { betterSqlite3Url } from './generated/asset-url.ts';

const FILE: AssetFile = {
  name: 'better-sqlite3.wasm',
  neededBy: 'better-sqlite3',
  sibling: atLoad(betterSqlite3Url),
};
function refuse(): never {
  throw new NotImplementedError(
    'better-sqlite3.file',
    'this realm has no files for SQLite; :memory: works',
  );
}
/** Without a host of files. */
const memoryOnly: SqliteFileHost = {
  sleep() {},
  canonical: (path) => path,
  control: refuse,
  fs: { statSyncOrNull: () => null, readFileRangeSync: refuse },
};

export const betterSqlite3Binding = (): object =>
  loadAsset(FILE, (bytes) => {
    const [module, js] = wasmLibrary(bytes);
    const open = runScript<typeof betterSqlite3>(new TextEncoder().encode(js), {
      NotImplementedError,
    });
    return open(module, () => sqliteFiles() ?? memoryOnly);
  });
