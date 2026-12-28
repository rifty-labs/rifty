import { type AssetFile, atLoad, loadScript } from '../../internal/asset-file.ts';
import { nodeDomainUrl } from './generated/asset-url.ts';

const FILE: AssetFile = {
  name: 'node-domain.js',
  neededBy: 'node:domain',
  sibling: atLoad(nodeDomainUrl),
};

/** `generated/node-domain.js` over its bindings; the isolate guest, which has no file, holds the text here. */
export const nodeDomainOver = (host: object): (() => object) => loadScript(FILE, host);
