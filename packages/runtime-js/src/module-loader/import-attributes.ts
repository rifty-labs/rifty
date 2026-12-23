import { parse as acornParse } from 'acorn';
import type { ImportAttributes } from './module-hooks.ts';

const NONE: ReadonlyMap<string, ImportAttributes> = new Map();

/** The attributes of a module's static imports by specifier, for the hooks' context. */
export function importAttributesOf(source: string): ReadonlyMap<string, ImportAttributes> {
  if (!/\bwith\b/.test(source)) return NONE;
  const found = new Map<string, ImportAttributes>();
  const { body } = acornParse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  for (const node of body) {
    if (!('attributes' in node) || node.attributes.length === 0 || !node.source) continue;
    const attributes: Record<string, string> = {};
    for (const { key, value } of node.attributes)
      attributes[key.type === 'Identifier' ? key.name : String(key.value)] = String(value.value);
    found.set(String(node.source.value), attributes);
  }
  return found;
}
