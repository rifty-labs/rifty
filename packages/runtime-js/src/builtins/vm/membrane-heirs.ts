/** What host objects take from a `node:vm` context's prototypes; no guest handle here. */
import type { MembraneHost } from './membrane-host.ts';

/**
 * Node's `value.constructor` is the context's own; this one has its name and prototype, a call
 * throws.
 */
export function standInConstructor(proto: object, name: string, host: MembraneHost): void {
  // biome-ignore lint/complexity/useArrowFunction: `new value.constructor()` reaches the throw.
  const value = function (): never {
    throw new host.NotImplementedError(
      `vm.${name} (the constructor of a value of another context)`,
    );
  };
  Object.defineProperty(value, 'name', { value: name, configurable: true });
  value.prototype = proto;
  Object.defineProperty(proto, 'constructor', { value, writable: true, configurable: true });
}

function descriptorOf(object: object, key: string | symbol): PropertyDescriptor | undefined {
  for (let o: object | null = object; o !== null; o = Reflect.getPrototypeOf(o)) {
    const own = Reflect.getOwnPropertyDescriptor(o, key);
    if (own) return own;
  }
  return undefined;
}

/**
 * `heir.key = value`, `heir` a host object or Proxy over the context's `object`: the property lands
 * on `heir`. `undefined`: `object` answers it, for a context's setter runs on the context's object,
 * as its getter does (what it writes to a host `this` is lost).
 */
export function setOnHeir(
  object: object,
  key: string | symbol,
  value: unknown,
  heir: unknown,
): boolean | undefined {
  const found = descriptorOf(object, key);
  if (found && !('value' in found)) return undefined;
  return Reflect.set(Object.create(null, found ? { [key]: found } : {}), key, value, heir);
}
