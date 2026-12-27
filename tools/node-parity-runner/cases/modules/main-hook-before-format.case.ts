import type { ParityCase } from '../../src/types.ts';
import { HOOKS, mainHookCase } from './main-hook-programs.ts';

/**
 * Node's order for a main: the ES module loader by name and package type alone, else the longest
 * registered hook first and the format from what the hook compiled. `.js`: `main-hook-esm-text`.
 */
const OFF = '--no-strip-types';
const [ownHook, rawHook, wrapHook, piratesHook] = HOOKS;
const runs = [
  ...HOOKS.flatMap((hook) => [
    [...hook, 'none/esm.ts'],
    [OFF, ...hook, 'none/esm.ts'],
    [...hook, 'none/esm.foo'],
  ]),
  ...[ownHook, rawHook].flatMap((hook) => [
    [OFF, ...hook, 'none/typed.ts'],
    [OFF, ...hook, 'none/typed.mts'],
    [...hook, 'none/typed.foo'],
    [...hook, 'none/typed.js'],
  ]),
  [OFF, ...ownHook, 'commonjs/typed.cts'],
  [...wrapHook, 'commonjs/esm.foo'],
  [OFF, ...piratesHook, 'commonjs/esm.mts'],
  // By name and package type alone: no hook.
  [...ownHook, 'none/esm.mts'],
  [...ownHook, 'module/esm.ts'],
  [...ownHook, 'module/esm.foo'],
  [...ownHook, 'module/esm.js'],
  // CommonJS by name in any package.
  [...ownHook, 'module/esm.cts'],
  [...rawHook, 'module/cjs.cts'],
  // The preload has run the main, or imports it: it runs once.
  ['-r', './required.cjs', 'none/esm.js'],
  ['-r', './imported.cjs', 'none/esm.js'],
  // The table is read once the main is in `require.cache`.
  ['-r', './getter.cjs', 'none/cjs.js'],
  // Refused for an ES module main only, the one a hook leaves included.
  ['--input-type=module', '-r', './quiet.cjs', 'none/esm.js'],
  ['--input-type=module', ...rawHook, 'none/esm.ts'],
  ['--input-type=module', ...ownHook, 'none/esm.ts'],
  // Not refused: the load cache has it.
  ['--input-type=module', '-r', './value.cjs', 'none/value.ts'],
  // Nor asked again by a hook of its suffix registered since.
  ['-r', './value-hook.cjs', 'none/value.ts'],
  // No hook: the format alone.
  [OFF, 'none/esm.ts'],
  [OFF, 'none/typed.ts'],
  ['none/typed.foo'],
];

export default mainHookCase(runs) satisfies ParityCase;
