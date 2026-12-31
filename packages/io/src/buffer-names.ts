/** Node's names of `Buffer`, its statics and prototype methods. */

/** Node's `name` of a prototype method that is not its key (`lib/internal/buffer.js`); the rest are their key. */
const NODE_METHOD_NAMES: Readonly<Record<string, string>> = {
  readUInt8: '',
  readUInt16LE: '',
  readUInt16BE: '',
  readUInt32LE: '',
  readUInt32BE: '',
  readInt8: '',
  readInt16LE: '',
  readInt16BE: '',
  readInt32LE: '',
  readInt32BE: '',
  readFloatLE: 'readFloatForwards',
  readFloatBE: 'readFloatBackwards',
  readDoubleLE: 'readDoubleForwards',
  readDoubleBE: 'readDoubleBackwards',
  writeFloatLE: 'writeFloatForwards',
  writeFloatBE: 'writeFloatBackwards',
  writeDoubleLE: 'writeDoubleForwards',
  writeDoubleBE: 'writeDoubleBackwards',
};

/** Node's second names, the same functions: `readUint8` of `readUInt8`, `toLocaleString` of `toString`. */
export function aliasAsNode(proto: Record<string, unknown>): void {
  for (const key of Object.getOwnPropertyNames(proto))
    if (key.includes('UInt')) proto[key.replace('UInt', 'Uint')] = proto[key];
  proto.toLocaleString = proto.toString;
}

/**
 * Every name of `Buffer`, its class, statics and prototype methods, set here once as Node's: a bundler
 * renames or drops identifiers (`Buffer3` beside `export const Buffer`, minified `n`, `compare2`).
 * Proven bundled three ways against live Node: `tests/buffer-names-bundled.test.ts`.
 */
export function nameAsNode(
  buffer: object,
  fastBuffer: object,
  statics: Readonly<Record<string, object>>,
): void {
  const name = (fn: object, value: string): void => {
    Object.defineProperty(fn, 'name', { value, configurable: true });
  };
  name(buffer, 'Buffer');
  name(fastBuffer, 'FastBuffer');
  for (const [key, fn] of Object.entries(statics)) name(fn, key);
  const proto = (fastBuffer as { prototype: object }).prototype;
  for (const key of Object.getOwnPropertyNames(proto)) {
    const fn: unknown = Object.getOwnPropertyDescriptor(proto, key)?.value;
    if (key === 'constructor' || typeof fn !== 'function') continue;
    name(fn, Object.hasOwn(NODE_METHOD_NAMES, key) ? (NODE_METHOD_NAMES[key] as string) : key);
  }
}
