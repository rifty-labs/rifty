import { expect, it } from 'vitest';
import * as root from '../src/index.ts';
import * as primitives from '../src/primitives.ts';

// The no-COI owner's start graph imports `./internal/primitives`, what runs a program the root: one
// module instance each (a `NotImplementedError` of either is the other's).
it('the root re-exports ./internal/primitives: the same bindings', () => {
  expect(Object.keys(primitives)).toContain('NotImplementedError');
  for (const name of Object.keys(primitives))
    expect(
      Object.is(root[name as keyof typeof root], primitives[name as keyof typeof primitives]),
      name,
    ).toBe(true);
});
