import { NotImplementedError, isNodeBuiltinSpecifier } from '@riftydev/io';
import { invalidArgType } from '../internal/node-received.ts';
import { readRuntimeGlobal } from '../internal/worker-globals.ts';

/**
 * Node's `process.getBuiltinModule(id)`: the object `require(id)` gives, `undefined` for a name
 * `module.isBuiltin` does not know. No hook sees it, and it is no load: ADR-0623's names wait for one.
 */
export function getBuiltinModule(id: string): unknown {
  if (typeof id !== 'string') throw invalidArgType('"id" argument', 'of type string', id);
  if (!isNodeBuiltinSpecifier(id)) return undefined;
  const builtin = readRuntimeGlobal('builtin');
  if (!builtin) throw new NotImplementedError('process.getBuiltinModule', 'no loader');
  return builtin(id.startsWith('node:') ? id : `node:${id}`);
}
