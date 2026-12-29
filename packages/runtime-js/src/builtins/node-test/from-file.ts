import { type AssetFile, loadScript } from '../../internal/asset-file.ts';
import { nodeTestUrl } from './generated/asset-url.ts';
import type { NodeTest, TestHost } from './node-test.ts';

const FILE: AssetFile = { name: 'node-test.js', neededBy: 'node:test', sibling: nodeTestUrl };

/** `generated/node-test.js` over its bindings. */
export const nodeTestOver = (host: TestHost): NodeTest => loadScript<NodeTest>(FILE, host);
