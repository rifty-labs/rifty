/** `import()` in code of `node:vm`: what its `importModuleDynamically` makes of it. */

import { NotImplementedError } from '@riftydev/io';
import { nodeStartupOptions } from '../../internal/node-startup-options.ts';
import { nodeError } from '../../internal/node-validators.ts';
import { URLConstructor, fileURLToPathPosix } from '../../internal/posix-file-url.ts';
import { readRuntimeGlobal } from '../../internal/worker-globals.ts';
import { dynamicImportAttributes } from '../../module-loader/import-attributes.ts';
import { readActiveNodeProcess } from '../process-bootstrap-identity.ts';
import { isModuleNamespaceObject } from '../util-types.ts';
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
const NotModule = nodeError(
  Error,
  'ERR_VM_MODULE_NOT_MODULE',
  () => 'Provided module is not an instance of Module',
);

export type Importer = (specifier: unknown, options?: unknown) => Promise<unknown>;

const warned = new WeakSet<object>();

/** The program's own `import()`, from the script's file, or its working directory where that names none. */
function mainImporter(filename = ''): Importer {
  const process = (readActiveNodeProcess() ?? globalThis.process) as {
    cwd(): string;
    emitWarning(text: string, type: string): void;
  };
  return async (specifier, options) => {
    if (!warned.has(process)) {
      warned.add(process);
      process.emitWarning(
        'vm.USE_MAIN_CONTEXT_DEFAULT_LOADER is an experimental feature and might change at any time',
        'ExperimentalWarning',
      );
    }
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
    // Node's other answer, a `vm.Module`, no program can have here.
    if (!isModuleNamespaceObject(module)) throw new NotModule();
    return module;
  };
}
