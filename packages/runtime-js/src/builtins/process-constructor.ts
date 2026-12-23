/**
 * Node's `process.constructor`: a plain function that initializes nothing, over the prototype every
 * process has. jest calls it on the copy it makes: `proto.constructor.call(copy)`.
 */
export function publicProcessConstructor(implementation: { readonly prototype: object }): void {
  const constructor = function process(this: unknown): unknown {
    return this;
  };
  // A minifier may drop the name (`[process]` in a MaxListeners warning, `process {` in inspect).
  Object.defineProperty(constructor, 'name', { value: 'process', configurable: true });
  Object.defineProperty(constructor, 'prototype', {
    value: implementation.prototype,
    writable: true,
  });
  Object.defineProperty(implementation.prototype, 'constructor', {
    value: constructor,
    writable: true,
    enumerable: false,
    configurable: true,
  });
}
