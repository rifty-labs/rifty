import { parse as acornParse } from 'acorn';
import type { ImportAttributes } from './module-hooks.ts';

/** V8's reading of the second argument of `import()`. */
export function dynamicImportAttributes(options: unknown): ImportAttributes | undefined {
  if (options === undefined) return undefined;
  if (!isObject(options)) throw new TypeError('The second argument to import() must be an object');
  const attributes: unknown = Reflect.get(options, 'with');
  if (attributes === undefined) return undefined;
  if (!isObject(attributes)) throw new TypeError("The 'with' option must be an object");
  const read: Record<string, string> = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (typeof value !== 'string') throw new TypeError('Import attribute value must be a string');
    read[key] = value;
  }
  return read;
}
const isObject = (value: unknown): value is object =>
  (typeof value === 'object' && value !== null) || typeof value === 'function';

const NONE: ReadonlyMap<string, ImportAttributes> = new Map();

/** The attributes of a module's static imports by specifier, for the hooks' context. */
export function importAttributesOf(source: string): ReadonlyMap<string, ImportAttributes> {
  if (!/\bwith\s*(?:\{|\/[*/])/.test(source)) return NONE;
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
