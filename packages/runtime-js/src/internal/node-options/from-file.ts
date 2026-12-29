import { type AssetFile, atLoad, loadScript } from '../asset-file.ts';
import { nodeOptionsAssetUrl } from './generated/asset-url.ts';
import type { nodeOptions } from './options.ts';

const FILE: AssetFile = {
  name: 'node-options.js',
  neededBy: 'an option of node, NODE_OPTIONS, process.allowedNodeEnvironmentFlags or a .env file',
  sibling: atLoad(nodeOptionsAssetUrl),
};

/** `generated/node-options.js` over its bindings; the isolate guest, which has no file, holds the text here. */
export const nodeOptionsOver = (host: object): typeof nodeOptions => loadScript(FILE, host);
