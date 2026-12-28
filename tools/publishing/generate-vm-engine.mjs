// The `host` engine of `node:vm` as the file a program's first context reads (ADR-0640) →
// runtime-js `builtins/vm/generated/vm-engine.js`: `builtins/vm/scope-engine.ts` and what it
// imports, by the pinned esbuild, names kept. What it shares with the bundle comes as `host`.
//   --write | --check
import { generateHostScript } from './generate-host-script.mjs';

/** Names `scope-engine-file.ts` hands over, by the module they are imported from. */
const HOST = {
  '@riftydev/io': ['NotImplementedError'],
  '@riftydev/io/internal': ['asyncContext', 'noteBuiltInPrototype'],
  acorn: ['Parser', 'getLineInfo', 'parse', 'tokTypes', 'tokenizer'],
  '../../internal/error-stack-hook.ts': [
    'addMessageRewrite',
    'restoreMessage',
    'setScriptText',
    'setSourceColumn',
  ],
  '../../internal/host-function.ts': ['HostFunction'],
  '../../internal/node-received.ts': ['invalidArgValue', 'outOfRange'],
  '../../internal/node-startup-options.ts': ['nodeStartupOptions'],
  '../../internal/node-validators.ts': ['nodeError', 'ERR_INVALID_ARG_TYPE', 'validators'],
  '../../internal/posix-file-url.ts': ['URLConstructor', 'fileURLToPathPosix'],
  '../../internal/proxy-identity.ts': ['runtimeProxy', 'installedProxyIdentity'],
  '../../internal/worker-globals.ts': ['readRuntimeGlobal'],
  '../../module-loader/async-context-rewrite.ts': ['markOf'],
  '../../module-loader/esm-ast.ts': ['transformEsm'],
  '../../module-loader/esm-job-evaluation.ts': ['evaluateAsyncJob', 'instantiateAsyncGraph'],
  '../../module-loader/esm-job-linker.ts': ['linkPreparedGraph'],
  '../../module-loader/esm-job-state.ts': ['createEsmJob'],
  '../../module-loader/function-construct-sites.ts': ['collectRoutingEdits'],
  '../../module-loader/registry.ts': ['createModuleRecord'],
  '../../module-loader/import-attributes.ts': ['dynamicImportAttributes'],
  '../../module-loader/script-rewrite.ts': ['rewriteScript'],
  '../host-async-hold.ts': ['maskContextText', 'maskSource', 'unmaskSource', 'wrapFunction'],
  '../process-bootstrap-identity.ts': ['readActiveNodeProcess'],
  '../util-types.ts': ['isModuleNamespaceObject'],
  './callsite-projection.ts': ['sourceColumn'],
  './realm-snapshot.ts': ['realmGlobals', 'realmMembers'],
  './script-offsets.ts': ['hostScriptSourceURL'],
  './types.ts': ['isVmContext'],
};

await generateHostScript({
  name: 'vm-engine.js',
  entry: 'builtins/vm/scope-engine.ts',
  exported: 'scopeEngine',
  host: HOST,
  copies: ['../../module-loader/syntax-fault.ts'],
  assetUrl: 'vmEngineAssetUrl',
  sourceURL: 'node:vm',
  generator: 'generate-vm-engine.mjs',
  command: 'vm-engine:generate',
});
