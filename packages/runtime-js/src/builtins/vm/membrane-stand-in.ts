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
