import { type AssetFile, atLoad, loadScript } from '../../internal/asset-file.ts';
import { nodeMembersUrl } from './generated/asset-url.ts';
import type { members } from './members.ts';

const FILE: AssetFile = {
  name: 'node-members.js',
  neededBy:
    '`fs.promises.open`, `url.parse`, `util.parseArgs`, `cluster` or a rare member of util, perf_hooks, dns, tls, crypto or process',
  sibling: atLoad(nodeMembersUrl),
};

/** `generated/node-members.js` over its bindings; the isolate guest, which has no file, holds the text here. */
export const nodeMembersOver = (host: object): typeof members => loadScript(FILE, host);
