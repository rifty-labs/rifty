import { type AssetFile, loadScript } from '../../internal/asset-file.ts';
import type { codec } from './codec.ts';
import { v8SerdesAssetUrl } from './generated/asset-url.ts';

const FILE: AssetFile = { name: 'v8-serdes.js', neededBy: 'node:v8', sibling: v8SerdesAssetUrl };

/** `generated/v8-serdes.js` over its bindings; the isolate guest, which has no file, holds the text here. */
export const serdesCodecOver = (host: object): typeof codec => loadScript(FILE, host);
