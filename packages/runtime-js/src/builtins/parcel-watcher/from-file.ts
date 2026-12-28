import { type AssetFile, loadScript } from '../../internal/asset-file.ts';
import type { parcelWatcher } from './binding.ts';
import { parcelWatcherUrl } from './generated/asset-url.ts';

const FILE: AssetFile = {
  name: 'parcel-watcher.js',
  neededBy: '@parcel/watcher',
  sibling: parcelWatcherUrl,
};

/** `generated/parcel-watcher.js` over its bindings; the isolate guest, which has no file, holds the text here. */
export const parcelWatcherOver = (host: object): typeof parcelWatcher => loadScript(FILE, host);
