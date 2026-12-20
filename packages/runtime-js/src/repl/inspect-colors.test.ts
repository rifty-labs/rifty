import { expect, it } from 'vitest';
import { inspect } from './inspect.ts';

// Declared deviation (backlog runtime-js/inspect-colors-ceilings): Node v24.16.0's `markNodeModules`
// restarts its search at -1 on such a frame and loops until out of heap; no parity row can run it.
it('a node_modules/<pkg> with no separator after it ends the stack-frame marks', () => {
  const error = new Error('x');
  error.stack = 'Error: x\n    at f (x/node_modules/@s/p/node_modules/pkg';
  expect(inspect(error, { colors: true })).toBe(
    'Error: x\n    at f (x/node_modules/\u001b[4m@s/p\u001b[24m/node_modules/pkg',
  );
});

it('a scoped node_modules/@scope with no separator after it ends the marks too', () => {
  const error = new Error('x');
  error.stack = 'Error: x\n    at f (x/node_modules/@scope';
  expect(inspect(error, { colors: true })).toBe('Error: x\n    at f (x/node_modules/@scope');
});
