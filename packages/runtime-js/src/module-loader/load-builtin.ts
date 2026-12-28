import { loadBuiltin } from '@riftydev/io';
import type { BuiltinOverrides } from '../internal/same-realm-loader.ts';
import { ModuleLoadError } from './errors.ts';

/**
 * Load a `node:`-prefixed builtin or throw `MODULE_NOT_FOUND`. Shared by sync
 * and async paths; deliberately returns raw CJS-shaped exports — the async path
 * materialises the record-owned namespace at the call site.
 */
export function loadBuiltinOrThrow(
  id: string,
  overrides?: BuiltinOverrides,
): Record<string, unknown> {
  const builtin = overrides?.get(id) ?? loadBuiltin(id);
  if (!builtin) throw new ModuleLoadError('MODULE_NOT_FOUND', id, `Built-in '${id}' not found`);
  return builtin;
}
