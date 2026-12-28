import { type AssetFile, atLoad, loadScript } from '../internal/asset-file.ts';
import { sourceMapAssetUrl } from './generated/asset-url.ts';
import type { SourceMapHost, SourceMaps } from './node-source-map.ts';

const FILE: AssetFile = {
  name: 'node-source-map.js',
  neededBy: 'source maps',
  sibling: atLoad(sourceMapAssetUrl),
};

/** `generated/node-source-map.js` over its bindings; the isolate guest, which has no file, holds the text here. */
export const nodeSourceMapOver = (host: SourceMapHost): SourceMaps =>
  loadScript<SourceMaps>(FILE, host);
