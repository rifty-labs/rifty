/**
 * The `host` engine as the dispatcher sees it: `vm-engine.js` (`scope-engine.ts` and what it
 * imports, by `tools/publishing/generate-vm-engine.mjs`), one file the program's first context or
 * script reads (ADR-0640). This is the part every bundle with `node:vm` carries.
 */
import { NotImplementedError } from '@riftydev/io';
import { asyncContext, noteBuiltInPrototype } from '@riftydev/io/internal';
import { parse } from 'acorn';
import {
  addMessageRewrite,
  restoreMessage,
  setScriptText,
  setSourceColumn,
} from '../../internal/error-stack-hook.ts';
import { HostFunction } from '../../internal/host-function.ts';
import { nodeError } from '../../internal/node-validators.ts';
import { installedProxyIdentity, runtimeProxy } from '../../internal/proxy-identity.ts';
import { rewriteScript } from '../../module-loader/script-rewrite.ts';
import { maskContextText, maskSource, unmaskSource, wrapFunction } from '../host-async-hold.ts';
import { sourceColumn } from './callsite-projection.ts';
import { vmEngineOver } from './engine-from-file.ts';
import { realmGlobals, realmMembers } from './realm-snapshot.ts';
import { hostScriptSourceURL } from './script-offsets.ts';
import type { VmEngine } from './types.ts';

/** What the file takes from the bundle: `HOST` of the generator names each one's module. */
const host = {
  NotImplementedError,
  asyncContext,
  noteBuiltInPrototype,
  parse,
  HostFunction,
  addMessageRewrite,
  restoreMessage,
  setSourceColumn,
  setScriptText,
  nodeError,
  runtimeProxy,
  installedProxyIdentity,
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

let loaded: VmEngine | undefined;
/** A failure is not kept: the next use reads again. */
function engine(): VmEngine {
  loaded ??= vmEngineOver(host);
  return loaded;
}

export const scopeEngine: VmEngine = {
  name: 'host',
  checkSyntax: (script) => engine().checkSyntax?.(script),
  initContext: (context, codeGeneration) => engine().initContext(context, codeGeneration),
  run: (script, context) => engine().run(script, context),
  disposeContext: (context) => loaded?.disposeContext(context),
};
