import type { ParityCase } from '../../src/types.ts';
import { HOOKS, mainHookCase } from './main-hook-programs.ts';

/** A `.js` or extensionless main with ES module syntax reaches the preloaded hook as text (`node -r @babel/register`). */
const runs = [
  ...HOOKS.flatMap((hook) =>
    ['none/esm.js', 'none/esm', 'none/tla.js', 'none/tla', 'none/cjs.js', 'none/cjs'].map((f) => [
      ...hook,
      f,
    ]),
  ),
  ...HOOKS.flatMap((hook) => ['commonjs/esm.js', 'commonjs/esm'].map((f) => [...hook, f])),
];

export default mainHookCase(runs) satisfies ParityCase;
