import { type AssetFile, atLoad, loadScript } from '../internal/asset-file.ts';
import { moduleHooksAssetUrl } from './generated/asset-url.ts';
import type { createHookedLoading } from './hooked-loading.ts';

const FILE: AssetFile = {
  name: 'module-hooks.js',
  neededBy: 'module.registerHooks()',
  sibling: atLoad(moduleHooksAssetUrl),
};

/** `generated/module-hooks.js` over its bindings; the isolate guest, which has no file, holds the text here. */
export const hookedLoadingOver = (host: object): typeof createHookedLoading =>
  loadScript(FILE, host);
