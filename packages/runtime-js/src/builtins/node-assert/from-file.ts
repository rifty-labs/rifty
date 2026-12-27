import { type AssetFile, loadScript } from '../../internal/asset-file.ts';
import { nodeAssertUrl } from './generated/asset-url.ts';
import type { AssertHost, AssertModule } from './node-assert.ts';

const FILE: AssetFile = {
  name: 'node-assert.js',
  neededBy: 'node:assert',
  sibling: nodeAssertUrl,
};

/** `generated/node-assert.js` over its bindings; the isolate guest, which has no file, holds the text here. */
export const nodeAssertOver = (host: AssertHost): AssertModule =>
  loadScript<AssertModule>(FILE, host);
