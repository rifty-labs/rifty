import { NotImplementedError, isNodeBuiltinSpecifier } from '@riftydev/io';
import { invalidArgType } from '../internal/node-received.ts';
import { readRuntimeGlobal } from '../internal/worker-globals.ts';

/**
 * Node's `process.getBuiltinModule(id)`: what `require(id)` gives, `undefined` for a name
 * `module.isBuiltin` does not know.
 */
export function getBuiltinModule(id: string): unknown {
  if (typeof id !== 'string') throw invalidArgType('"id" argument', 'of type string', id);
  if (!isNodeBuiltinSpecifier(id)) return undefined;
  const createRequire = readRuntimeGlobal('createRequireImpl');
  if (!createRequire) throw new NotImplementedError('process.getBuiltinModule', 'no loader');
  return createRequire('/')(id);
}
