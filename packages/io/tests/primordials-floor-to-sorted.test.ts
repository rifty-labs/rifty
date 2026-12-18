/**
 * Chromium 108 floor seed `primordials.ArrayPrototypeToSorted` (no native `toSorted`) against the
 * engine's own `Array.prototype.toSorted` (Node v24.16.0): one child deletes the native method
 * before io evaluates, then calls both on the same inputs. Also: intrinsics a guest replaces after
 * load reach none of it.
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const tsx = createRequire(import.meta.url).resolve('tsx');

it('seeded ArrayPrototypeToSorted answers as the native toSorted', () => {
  const out = JSON.parse(
    execFileSync(
      process.execPath,
      [
        '--import',
        tsx,
        '--input-type=module',
        '-e',
        `
        const native = Array.prototype.toSorted;
        delete Array.prototype.toSorted;
        const { primordials } = await import(${JSON.stringify(join(here, '../src/primordials/node-primordials.ts'))});
        const seeded = primordials.ArrayPrototypeToSorted;
        const apply = Reflect.apply;
        const run = (f, self, args) => {
          try { return { value: apply(f, undefined, [self, ...args]) }; }
          catch (e) { return { error: e.constructor.name }; }
        };
        const nativeCall = (self, ...args) => apply(native, self, args);
        const byLen = (a, b) => a.length - b.length;
        const cases = [
          [['b', 'a', 'c']],
          [[3, 1, 10, 2]],
          [[3, 1, 10, 2], (a, b) => a - b],
          [[, 'b', undefined, 'a', ,]],
          [['food', 'foo', 'fob'], byLen],
          [{ length: '3', 0: 'c', 1: 'a', 2: 'b' }],
          [{ length: 2.9, 0: 'b', 1: 'a' }],
          [{ length: -1, 0: 'x' }],
          [{ length: undefined, 0: 'x' }],
          [{ length: NaN }],
          [{ length: 2 ** 32 }],
          ['cab'],
          [null],
          [undefined],
          [['b', 'a'], 1],
          [null, 1],
          [{ length: Symbol() }],
          [{ length: 1n }],
        ];
        const rows = cases.map(([self, ...args]) => [
          JSON.stringify(run(seeded, self, args)),
          JSON.stringify(run(nativeCall, self, args)),
        ]);
        // A hole read through a prototype index setter / getter: the copy defines, never sets.
        Object.defineProperty(Array.prototype, '0', { configurable: true, set() { throw new Error('setter'); }, get() { return 'proto'; } });
        rows.push([JSON.stringify(run(seeded, [, 'a'], [])), JSON.stringify(run(nativeCall, [, 'a'], []))]);
        delete Array.prototype[0];
        // An inherited descriptor field (\`Object.prototype.get\`) reaches no copy.
        Object.prototype.get = function () {};
        rows.push([JSON.stringify(run(seeded, ['b', 'a'], [])), JSON.stringify(run(nativeCall, ['b', 'a'], []))]);
        delete Object.prototype.get;
        const saved = { Array, Reflect, TypeError, RangeError, Math, Object };
        const assign = Object.assign;
        globalThis.Array = function () { throw new Error('guest Array'); };
        globalThis.Reflect = { apply() { throw new Error('guest Reflect'); } };
        globalThis.TypeError = function () { throw new Error('guest TypeError'); };
        globalThis.RangeError = function () { throw new Error('guest RangeError'); };
        globalThis.Math = {};
        globalThis.Object = function () { throw new Error('guest Object'); };
        const replaced = [run(seeded, ['b', 'a'], []), run(seeded, ['b'], [1]), run(seeded, { length: 2 ** 32 }, [])];
        assign(globalThis, saved);
        process.stdout.write(JSON.stringify({ rows, replaced: JSON.stringify(replaced) }));
        `,
      ],
      { encoding: 'utf8' },
    ),
  ) as { rows: [string, string][]; replaced: string };
  for (const [seeded, native] of out.rows) expect(seeded).toBe(native);
  expect(out.replaced).toBe(
    JSON.stringify([{ value: ['a', 'b'] }, { error: 'TypeError' }, { error: 'RangeError' }]),
  );
});
