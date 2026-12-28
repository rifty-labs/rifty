import { type AssetFile, atLoad, loadScript } from '../../internal/asset-file.ts';
import { watchModeAssetUrl } from './generated/asset-url.ts';
import type { watchMode } from './watch-mode.ts';

const FILE: AssetFile = {
  name: 'watch-mode.js',
  neededBy: 'node --watch',
  sibling: atLoad(watchModeAssetUrl),
};

/** `generated/watch-mode.js`; the isolate guest, which starts no process, has none. */
export const watchModeFromFile = (): typeof watchMode => loadScript(FILE, {});
