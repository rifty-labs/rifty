/** The native binding rifty gives `@parcel/watcher`: `binding.ts`, one file its first load reads (ADR-0640, ADR-0730). */
import { runInFrame } from '@riftydev/io/internal';
import { VfsError } from '@riftydev/vfs/internal';
import { noCoiOwnerUnanswered } from '../../ipc/owner-unanswered.ts';
import { Buffer } from '../buffer.ts';
import { ioTurn, valueOf } from '../fs-io-turn.ts';
import { nsOf } from '../fs-stats.ts';
import { syncMirror } from '../fs-sync-mirror.ts';
import { FSWatcher } from '../fs-watch.ts';
import { readFileSync, writeFileSync } from '../fs.ts';
import type { parcelWatcher as Binding } from './binding.ts';
import { parcelWatcherOver } from './from-file.ts';

/** What the file takes from the bundle: `HOST` of the generator names each one's module. */
const host = {
  // Before a program can replace them.
  ...{ BigInt, Error, Map, RegExp, Set, TypeError, WeakMap },
  runInFrame,
  VfsError,
  Buffer,
  ioTurn,
  valueOf,
  nsOf,
  syncMirror,
  FSWatcher,
  noCoiOwnerUnanswered,
  readFileSync,
  writeFileSync,
};

export const parcelWatcher = (): typeof Binding => parcelWatcherOver(host);
