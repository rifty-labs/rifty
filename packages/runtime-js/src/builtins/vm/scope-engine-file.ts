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
import { outOfRange } from '../../internal/node-received.ts';
import { nodeStartupOptions } from '../../internal/node-startup-options.ts';
import { ERR_INVALID_ARG_TYPE, nodeError, validators } from '../../internal/node-validators.ts';
import { URLConstructor, fileURLToPathPosix } from '../../internal/posix-file-url.ts';
import { installedProxyIdentity, runtimeProxy } from '../../internal/proxy-identity.ts';
import { readRuntimeGlobal } from '../../internal/worker-globals.ts';
import { coverage } from '../../module-loader/coverage-edits.ts';
import { dynamicImportAttributes } from '../../module-loader/import-attributes.ts';
import { rewriteScript } from '../../module-loader/script-rewrite.ts';
import { maskContextText, maskSource, unmaskSource, wrapFunction } from '../host-async-hold.ts';
import { readActiveNodeProcess } from '../process-bootstrap-identity.ts';
import { isModuleNamespaceObject } from '../util-types.ts';
import { sourceColumn } from './callsite-projection.ts';
import { vmEngineOver } from './engine-from-file.ts';
import { realmGlobals, realmMembers } from './realm-snapshot.ts';
import { hostScriptSourceURL } from './script-offsets.ts';
import type { SourceSyntax } from './source-syntax.ts';
import { type HostVmEngine, isVmContext } from './types.ts';

/** What the file takes from the bundle: `HOST` of the generator names each one's module. */
const host = {
  NotImplementedError,
  asyncContext,
  noteBuiltInPrototype,
  parse,
  Parser,
  getLineInfo,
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
  nodeStartupOptions,
  readRuntimeGlobal,
  URLConstructor,
  fileURLToPathPosix,
  dynamicImportAttributes,
  readActiveNodeProcess,
  isModuleNamespaceObject,
  runtimeProxy,
  installedProxyIdentity,
  coverage,
  rewriteScript,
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

/** What V8 says of a file that does not compile; read with the engine, whatever `node:vm` runs on. */
export const sourceSyntax = (): SourceSyntax => engine().syntax;

export const scopeEngine: HostVmEngine = {
  name: 'host',
  get syntax() {
    return engine().syntax;
  },
  checkSyntax: (script) => engine().checkSyntax?.(script),
  initContext: (context, codeGeneration) => engine().initContext(context, codeGeneration),
  createGlobal: (codeGeneration) => engine().createGlobal(codeGeneration),
  run: (script, context) => engine().run(script, context),
  compileFunction: (...args) => engine().compileFunction(...args),
  disposeContext: (context) => loaded?.disposeContext(context),
};
