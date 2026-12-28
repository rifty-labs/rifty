import { type AssetFile, atLoad, loadScript } from '../../internal/asset-file.ts';
import { nodeSocketsUrl } from './generated/asset-url.ts';

const FILE: AssetFile = {
  name: 'node-sockets.js',
  neededBy: 'net.BlockList / net.SocketAddress',
  sibling: atLoad(nodeSocketsUrl),
};

/** `generated/node-sockets.js` over its bindings; the isolate guest, which has no file, holds the text here. */
export const nodeSocketsOver = (host: object): unknown => loadScript(FILE, host);
