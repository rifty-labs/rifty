/** `import()` in code of `node:vm`: what its `importModuleDynamically` makes of it. */

import { NotImplementedError } from '@riftydev/io';
import { nodeStartupOptions } from '../../internal/node-startup-options.ts';
import { nodeError } from '../../internal/node-validators.ts';
import { URLConstructor, fileURLToPathPosix } from '../../internal/posix-file-url.ts';
import { readRuntimeGlobal } from '../../internal/worker-globals.ts';
import { dynamicImportAttributes } from '../../module-loader/import-attributes.ts';
import { readActiveNodeProcess } from '../process-bootstrap-identity.ts';
import { isModuleNamespaceObject } from '../util-types.ts';
import { moduleWraps } from './module-wrap.ts';
import type { CompiledScript } from './types.ts';

const CallbackMissing = nodeError(
  TypeError,
  'ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING',
  () => 'A dynamic import callback was not specified.',
);
const CallbackMissingFlag = nodeError(
  TypeError,
  'ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG',
  () => 'A dynamic import callback was invoked without --experimental-vm-modules',
);
export const NotModule = nodeError(
  Error,
  'ERR_VM_MODULE_NOT_MODULE',
  () => 'Provided module is not an instance of Module',
);

export type Importer = (specifier: unknown, options?: unknown) => Promise<unknown>;

const warned = new Map<string, WeakSet<object>>();
/** Node's warning on a feature's first use, once a program. */
export function warnExperimental(feature: string): void {
  const process = programProcess();
  const programs = warned.get(feature) ?? new WeakSet();
  if (programs.has(process)) return;
  warned.set(feature, programs.add(process));
  process.emitWarning(
    `${feature} is an experimental feature and might change at any time`,
    'ExperimentalWarning',
  );
}

const programProcess = () =>
  (readActiveNodeProcess() ?? globalThis.process) as {
    cwd(): string;
    emitWarning(text: string, type: string): void;
  };

/** The program's own `import()`, from the script's file, or its working directory where that names none. */
function mainImporter(filename = ''): Importer {
  const process = programProcess();
  return async (specifier, options) => {
    warnExperimental('vm.USE_MAIN_CONTEXT_DEFAULT_LOADER');
    const from = readRuntimeGlobal('importFrom');
    if (from && filename.startsWith('/')) return from(filename)(specifier, options);
    if (from && filename.startsWith('file:'))
      return from(fileURLToPathPosix(filename))(specifier, options);
    if (from && !URLConstructor.canParse(filename))
      return from(`${process.cwd()}/-`)(specifier, options);
    throw new NotImplementedError(
      'vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER',
      from ? `import() from ${filename}` : 'no module loader runs this program',
    );
  };
}

/** Only `import()` of the running code asks: a script without one may have any option. */
export function importer(script: CompiledScript | undefined): Importer {
  const callback = script?.importModule;
  if (typeof callback === 'symbol') return mainImporter(script?.filename);
  return async (specifier, options) => {
    const name = `${specifier}`;
    const attributes = Object.assign(Object.create(null), dynamicImportAttributes(options));
    if (typeof callback !== 'function') throw new CallbackMissing();
    if (!nodeStartupOptions().vmModules) throw new CallbackMissingFlag();
    const args = [name, script?.referrer, attributes, 'evaluation'];
    const module: unknown = await Reflect.apply(callback, undefined, args);
    if (isModuleNamespaceObject(module)) return module;
    if (!moduleWraps.has(module as object)) throw new NotModule();
    const made = module as { status: string; error: unknown; namespace: object };
    if (made.status === 'errored') throw made.error;
    return made.namespace;
  };
}
