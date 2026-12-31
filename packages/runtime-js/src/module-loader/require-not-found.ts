/** `require`'s miss, out of `module-hooks.js`: it reads the bundle's parent slot, not a copy (ADR-0640). */
import { moduleParentOf } from '../builtins/module.ts';
import { ModuleLoadError } from './errors.ts';
import { type Requirer, cannotFind, requireStackOf } from './not-found-errors.ts';

/**
 * `require()` that finds nothing, and an entry that is not there (Node runs it through its CommonJS
 * loader, `requireStack: []`): `loader.import(entryPath, entryPath)` names itself.
 */
export function requireNotFound(
  specifier: string,
  fromFile: string,
  entry: boolean,
  requirer?: Requirer,
): ModuleLoadError {
  const stack = requirer ? requireStackOf(requirer, moduleParentOf) : entry ? [] : [fromFile];
  return new ModuleLoadError(
    'MODULE_NOT_FOUND',
    specifier,
    cannotFind(specifier, stack),
    fromFile,
    stack,
  );
}
