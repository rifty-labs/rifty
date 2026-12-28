/**
 * The `host` engine as the dispatcher sees it: `vm-engine.js` (`scope-engine.ts` and what it
 * imports, by `tools/publishing/generate-vm-engine.mjs`), one file the program's first context or
 * script reads (ADR-0640). This is the part every bundle with `node:vm` carries.
 */
import { NotImplementedError } from '@riftydev/io';
import { asyncContext, noteBuiltInPrototype } from '@riftydev/io/internal';
import { Parser, getLineInfo, parse, tokTypes, tokenizer } from 'acorn';
import {
  addMessageRewrite,
  restoreMessage,
  setScriptText,
  setSourceColumn,
} from '../../internal/error-stack-hook.ts';
import { HostFunction } from '../../internal/host-function.ts';
import { invalidArgValue, outOfRange } from '../../internal/node-received.ts';
import { nodeStartupOptions } from '../../internal/node-startup-options.ts';
import { ERR_INVALID_ARG_TYPE, nodeError, validators } from '../../internal/node-validators.ts';
import { URLConstructor, fileURLToPathPosix } from '../../internal/posix-file-url.ts';
import { installedProxyIdentity, runtimeProxy } from '../../internal/proxy-identity.ts';
import { readRuntimeGlobal } from '../../internal/worker-globals.ts';
import { markOf } from '../../module-loader/async-context-rewrite.ts';
import { transformEsm } from '../../module-loader/esm-ast.ts';
import { evaluateAsyncJob, instantiateAsyncGraph } from '../../module-loader/esm-job-evaluation.ts';
import { linkPreparedGraph } from '../../module-loader/esm-job-linker.ts';
import { createEsmJob } from '../../module-loader/esm-job-state.ts';
import { collectRoutingEdits } from '../../module-loader/function-construct-sites.ts';
import { dynamicImportAttributes } from '../../module-loader/import-attributes.ts';
import { createModuleRecord } from '../../module-loader/registry.ts';
import { rewriteScript } from '../../module-loader/script-rewrite.ts';
import { maskContextText, maskSource, unmaskSource, wrapFunction } from '../host-async-hold.ts';
import { readActiveNodeProcess } from '../process-bootstrap-identity.ts';
import { isModuleNamespaceObject } from '../util-types.ts';
import { sourceColumn } from './callsite-projection.ts';
import { vmEngineOver } from './engine-from-file.ts';
import { realmGlobals, realmMembers } from './realm-snapshot.ts';
import { hostScriptSourceURL } from './script-offsets.ts';
import { type HostVmEngine, isVmContext } from './types.ts';

/** What the file takes from the bundle: `HOST` of the generator names each one's module. */
const host = {
  NotImplementedError,
  asyncContext,
  noteBuiltInPrototype,
  Parser,
  getLineInfo,
  parse,
  tokTypes,
  tokenizer,
  HostFunction,
  addMessageRewrite,
  restoreMessage,
  setSourceColumn,
  setScriptText,
  nodeError,
  ERR_INVALID_ARG_TYPE,
  validators,
  outOfRange,
  invalidArgValue,
  nodeStartupOptions,
  readRuntimeGlobal,
  URLConstructor,
  fileURLToPathPosix,
  dynamicImportAttributes,
  readActiveNodeProcess,
  isModuleNamespaceObject,
  runtimeProxy,
  installedProxyIdentity,
  rewriteScript,
  // `vm.Module` over the loader's own graph.
  markOf,
  transformEsm,
  collectRoutingEdits,
  createModuleRecord,
  createEsmJob,
  linkPreparedGraph,
  instantiateAsyncGraph,
  evaluateAsyncJob,
  maskContextText,
  maskSource,
  unmaskSource,
  wrapFunction,
  realmGlobals,
  realmMembers,
  hostScriptSourceURL,
  sourceColumn,
  isVmContext,
};

let loaded: HostVmEngine | undefined;
/** A failure is not kept: the next use reads again. */
function engine(): HostVmEngine {
  loaded ??= vmEngineOver(host);
  return loaded;
}

export const scopeEngine: HostVmEngine = {
  name: 'host',
  checkSyntax: (script) => engine().checkSyntax?.(script),
  initContext: (context, codeGeneration) => engine().initContext(context, codeGeneration),
  createGlobal: (codeGeneration) => engine().createGlobal(codeGeneration),
  run: (script, context) => engine().run(script, context),
  modules: (contextEngine) => engine().modules(contextEngine),
  compileFunction: (...args) => engine().compileFunction(...args),
  disposeContext: (context) => loaded?.disposeContext(context),
};
