/**
 * Node's `process.constructor`: a plain function that initializes nothing, over the prototype every
 * process has. jest calls it on the copy it makes: `proto.constructor.call(copy)`.
 */
export function publicProcessConstructor(implementation: { readonly prototype: object }): void {
  // Named by a property key: a bundler renames or drops a function's own name, and V8 prints that
  // one (`object '#<process>'` in a TypeError).
  const { process: constructor } = {
    process: function (this: unknown): unknown {
      return this;
    },
  };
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
