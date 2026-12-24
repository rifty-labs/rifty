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

/**
 * `heir.key = value` where `heir` inherits from a context's object: by the object's own property
 * and prototype, as an ordinary object's; the property lands on `heir`.
 */
export function setOnHeir(
  proto: object | null,
  own: PropertyDescriptor | undefined,
  key: string | symbol,
  value: unknown,
  heir: unknown,
): boolean {
  return Reflect.set(Object.create(proto, own ? { [key]: own } : {}), key, value, heir);
}
