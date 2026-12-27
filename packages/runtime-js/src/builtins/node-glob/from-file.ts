import { type AssetFile, atLoad, loadScript } from '../../internal/asset-file.ts';
import { nodeGlobUrl } from './generated/asset-url.ts';

const FILE: AssetFile = {
  name: 'node-glob.js',
  neededBy: 'fs.glob / path.matchesGlob',
  sibling: atLoad(nodeGlobUrl),
};

/** `generated/node-glob.js` over its bindings; the isolate guest, which has no file, holds the text here. */
export const nodeGlobOver = (host: object): unknown => loadScript(FILE, host);
