import { describe, expect, it } from 'vitest';
import { transformEsm } from './esm-ast.ts';

/** The body as strict code: a `vm.SourceTextModule`'s is, the loader's own is not yet (compat ❌). */
function run(source: string): Record<string, unknown> {
  const { helpers, instantiationBody, body } = transformEsm(source, '/m.mjs', false);
  const slots: Record<string, unknown> = {};
  new Function(
    helpers.slots,
    helpers.rebuildExports,
    helpers.runtimeObject,
    `"use strict";${instantiationBody}${body}`,
  )(slots, () => {}, Object);
  return slots;
}

describe('a default export in strict code', () => {
  it.each([
    ['a function', 'export default function f() { return 1 }'],
    ['an anonymous function', 'export default function () { return 1 }'],
    ['a class', 'export default class f { }'],
  ])('%s', (_, source) => {
    expect(run(source).default).toBeTypeOf('function');
  });

  it('is the binding: a later write to the function is read', () => {
    expect(run('export default function f() {}\nf = 2;').default).toBe(2);
  });
});
