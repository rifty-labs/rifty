/**
 * The `rewrite` engine as the dispatcher sees it: `vm-engine.js` (`scope-engine.ts` and what it
 * imports, by `tools/publishing/generate-vm-engine.mjs`), one file the program's first context or
 * script reads (ADR-0640). This is the part every bundle with `node:vm` carries.
 */
import { NotImplementedError } from '@riftydev/io';
import { asyncContext } from '@riftydev/io/internal';
import { parse } from 'acorn';
import { type AssetFile, loadScript } from '../../internal/asset-file.ts';
import {
  addMessageRewrite,
  restoreMessage,
  setSourceColumn,
} from '../../internal/error-stack-hook.ts';
import { HostFunction } from '../../internal/host-function.ts';
import { nodeError } from '../../internal/node-validators.ts';
import { runtimeProxy } from '../../internal/proxy-identity.ts';
import { rewriteScript } from '../../module-loader/script-rewrite.ts';
import { maskContextText, maskSource, unmaskSource, wrapFunction } from '../host-async-hold.ts';
import { sourceColumn } from './callsite-projection.ts';
import { vmEngineAssetUrl } from './generated/asset-url.ts';
import { realmGlobals, realmMembers } from './realm-snapshot.ts';
import { hostScriptSourceURL } from './script-offsets.ts';
import type { VmEngine } from './types.ts';

/** What the file takes from the bundle: `HOST` of the generator names each one's module. */
const host = {
  NotImplementedError,
  asyncContext,
  parse,
  HostFunction,
  addMessageRewrite,
  restoreMessage,
  setSourceColumn,
  nodeError,
  runtimeProxy,
  rewriteScript,
  maskContextText,
  maskSource,
  unmaskSource,
  wrapFunction,
  realmGlobals,
  realmMembers,
  hostScriptSourceURL,
  sourceColumn,
};

const FILE: AssetFile = { name: 'vm-engine.js', neededBy: 'node:vm', sibling: vmEngineAssetUrl };

let loaded: VmEngine | undefined;
/** A failure is not kept: the next use reads again. */
function engine(): VmEngine {
  loaded ??= loadScript<VmEngine>(FILE, host);
  return loaded;
}

export const scopeEngine: VmEngine = {
  name: 'rewrite',
  checkSyntax: (code) => engine().checkSyntax?.(code),
  initContext: (context, codeGeneration) => engine().initContext(context, codeGeneration),
  run: (script, context) => engine().run(script, context),
  disposeContext: (context) => loaded?.disposeContext(context),
};
