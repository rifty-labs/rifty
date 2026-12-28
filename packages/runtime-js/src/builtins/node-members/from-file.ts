import { type AssetFile, atLoad, loadScript } from '../../internal/asset-file.ts';
import { nodeMembersUrl } from './generated/asset-url.ts';
import type { members } from './members.ts';

const FILE: AssetFile = {
  name: 'node-members.js',
  neededBy: '`http2`, `cluster` or a rare member of util, dns, tls, crypto or process',
  sibling: atLoad(nodeMembersUrl),
};

/** `generated/node-members.js` over its bindings; the isolate guest, which has no file, holds the text here. */
export const nodeMembersOver = (host: object): typeof members => loadScript(FILE, host);
