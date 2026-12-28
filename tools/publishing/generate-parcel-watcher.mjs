// rifty's native binding of `@parcel/watcher` as the file its first load reads (ADR-0640, ADR-0730) →
// runtime-js `builtins/parcel-watcher/generated/parcel-watcher.js`: `binding.ts` beside it. What it
// shares with the bundle comes as `host`.
//   --write | --check
import { generateHostScript } from './generate-host-script.mjs';

/** Names `builtins/parcel-watcher/index.ts` hands over, by the module they are imported from. */
const HOST = {
  '@riftydev/io/internal': ['runInFrame'],
  '@riftydev/vfs/internal': ['VfsError'],
  '../buffer.ts': ['Buffer'],
  '../fs-io-turn.ts': ['ioTurn', 'valueOf'],
  '../fs-stats.ts': ['nsOf'],
  '../fs-sync-mirror.ts': ['syncMirror'],
  '../fs-watch.ts': ['FSWatcher'],
  '../../ipc/owner-unanswered.ts': ['noCoiOwnerUnanswered'],
  '../fs.ts': ['readFileSync', 'writeFileSync'],
};

await generateHostScript({
  name: 'parcel-watcher.js',
  entry: 'builtins/parcel-watcher/binding.ts',
  exported: 'parcelWatcher',
  host: HOST,
  globals: ['BigInt', 'Error', 'Map', 'RegExp', 'Set', 'TypeError', 'WeakMap'],
  assetUrl: 'parcelWatcherUrl',
  sourceURL: 'rifty:parcel-watcher',
  generator: 'generate-parcel-watcher.mjs',
  command: 'parcel-watcher:generate',
});
