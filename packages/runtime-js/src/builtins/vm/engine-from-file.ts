import { type AssetFile, atLoad, loadScript } from '../../internal/asset-file.ts';
import { vmEngineAssetUrl } from './generated/asset-url.ts';
import type { HostVmEngine } from './types.ts';

const FILE: AssetFile = {
  name: 'vm-engine.js',
  neededBy: 'node:vm',
  sibling: atLoad(vmEngineAssetUrl),
};

/** `generated/vm-engine.js` over its bindings; the isolate guest, which has no file, holds the text here. */
export const vmEngineOver = (host: object): HostVmEngine => loadScript<HostVmEngine>(FILE, host);
