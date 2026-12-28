import { type AssetFile, atLoad, loadScript } from '../../internal/asset-file.ts';
import type { copyPaths } from './copy-paths.ts';
import { fsCpAssetUrl } from './generated/asset-url.ts';

const FILE: AssetFile = { name: 'fs-cp.js', neededBy: 'fs.cp()', sibling: atLoad(fsCpAssetUrl) };

/** `generated/fs-cp.js` over its bindings; the isolate guest, which has no file, holds the text here. */
export const copyPathsOver = (host: object): typeof copyPaths => loadScript(FILE, host);
