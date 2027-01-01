import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { NodeProcess } from '../builtins/process.ts';
import { captureNodeProcessGlobals } from './node-process-globals.ts';

const TSX = fileURLToPath(new URL('../../../../node_modules/.bin/tsx', import.meta.url));

it('identifies the non-extensible process when an identity slot was deleted', () => {
  const proc = new NodeProcess();
  const restore = captureNodeProcessGlobals(false, proc);
  Reflect.deleteProperty(proc, 'arch');
  Object.preventExtensions(proc);
  expect(restore()).toEqual({
    unrestored: null,
    retire: true,
    lostValue: 'process.arch deleted while process is not extensible',
  });
});

// ADR-0581: a realm reused for in-place `node` processes gives each one Node's
// starting `Error.prepareStackTrace` / `Error.stackTraceLimit`; a slot that
// cannot go back retires the realm, never the program's own result.
describe('captureNodeProcessGlobals restores the Error stack slots', () => {
  it('assigned, deleted and redefined slots come back as captured', () => {
    const before = {
      prepareStackTrace: Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace'),
      stackTraceLimit: Object.getOwnPropertyDescriptor(Error, 'stackTraceLimit'),
    };
    const restore = captureNodeProcessGlobals(false);
    Error.prepareStackTrace = () => 'guest';
    Error.stackTraceLimit = 3;
    expect(restore()).toEqual({ unrestored: null, retire: false, lostValue: null });
    expect(Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace')).toEqual(
      before.prepareStackTrace,
    );
    expect(Object.getOwnPropertyDescriptor(Error, 'stackTraceLimit')).toEqual(
      before.stackTraceLimit,
    );

    const again = captureNodeProcessGlobals(false);
    Reflect.deleteProperty(Error, 'prepareStackTrace');
    Object.defineProperty(Error, 'stackTraceLimit', { get: () => 1, configurable: true });
    expect(again()).toEqual({ unrestored: null, retire: false, lostValue: null });
    expect(Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace')).toEqual(
      before.prepareStackTrace,
    );
    expect(Object.getOwnPropertyDescriptor(Error, 'stackTraceLimit')).toEqual(
      before.stackTraceLimit,
    );
  });

  it('a hook assigned through the accessor, then deleted with it, does not come back', () => {
    const HOOK = JSON.stringify(fileURLToPath(new URL('./error-stack-hook.ts', import.meta.url)));
    const code = `import { installStackProjection } from ${HOOK};
import { captureNodeProcessGlobals } from ${JSON.stringify(MODULE)};
installStackProjection();
const restore = captureNodeProcessGlobals(false);
Error.prepareStackTrace = () => 'the last program';
delete Error.prepareStackTrace;
const result = restore();
process.stdout.write(JSON.stringify([result, new Error('x').stack.split('\\n')[0]]));`;
    const child = spawnSync(TSX, ['--eval', code], { encoding: 'utf8' });
    expect(child.status, child.stderr).toBe(0);
    expect(JSON.parse(child.stdout)).toEqual([RESTORED, 'Error: x']);
  });

  // Freezing `Error` would poison this test worker: each case runs in a fresh Node process.
  const MODULE = fileURLToPath(new URL('./node-process-globals.ts', import.meta.url));
  const RESTORED = { unrestored: null, retire: false, lostValue: null };
  const RETIRE = { unrestored: null, retire: true, lostValue: null };
  const LOST = (slot: string) => ({ unrestored: null, retire: true, lostValue: slot });
  // [label, guest code, restore() result, what the slots read afterwards]
  const cases: readonly [string, string, unknown][] = [
    [
      'an attribute only: stackTraceLimit non-enumerable',
      'Object.defineProperty(Error, "stackTraceLimit", { enumerable: false });',
      RESTORED,
    ],
    [
      'an attribute only: prepareStackTrace non-writable',
      'Object.defineProperty(Error, "prepareStackTrace", { writable: false });',
      RESTORED,
    ],
    [
      'an attribute only: prepareStackTrace enumerable',
      'Object.defineProperty(Error, "prepareStackTrace", { enumerable: true });',
      RESTORED,
    ],
    [
      'Object.freeze(Error), values unchanged: attributes cannot go back',
      'Object.freeze(Error);',
      RETIRE,
    ],
    ['Object.seal(Error)', 'Object.seal(Error);', RETIRE],
    ['Object.preventExtensions(Error)', 'Object.preventExtensions(Error);', RETIRE],
    [
      'a hook set, then Error frozen',
      'Error.prepareStackTrace = () => "guest"; Object.freeze(Error);',
      LOST('Error.prepareStackTrace changed and made read-only and non-configurable'),
    ],
    [
      'stackTraceLimit made non-configurable',
      'Object.defineProperty(Error, "stackTraceLimit", { configurable: false });',
      RETIRE,
    ],
    // Review round 4, N1: the attributes stay lost, the value goes back alone.
    [
      'stackTraceLimit changed, then Error sealed',
      'Error.stackTraceLimit = 3; Object.seal(Error);',
      RETIRE,
    ],
    [
      'stackTraceLimit changed and made non-configurable, still writable',
      'Error.stackTraceLimit = 3; Object.defineProperty(Error, "stackTraceLimit", { configurable: false });',
      RETIRE,
    ],
    [
      'stackTraceLimit a non-configurable getter',
      'Object.defineProperty(Error, "stackTraceLimit", { get: () => 10, configurable: false });',
      LOST('Error.stackTraceLimit replaced by a non-configurable accessor'),
    ],
    [
      'prepareStackTrace deleted, then Error non-extensible',
      'delete Error.prepareStackTrace; Object.preventExtensions(Error);',
      LOST('Error.prepareStackTrace deleted while Error is not extensible'),
    ],
  ];
  for (const [label, guest, expected] of cases) {
    it(label, () => {
      const code = `import { captureNodeProcessGlobals } from ${JSON.stringify(MODULE)};
const slots = () => JSON.stringify(['prepareStackTrace', 'stackTraceLimit'].map((k) => Object.getOwnPropertyDescriptor(Error, k)));
const before = slots();
const restore = captureNodeProcessGlobals(false); ${guest}
const result = restore();
process.stdout.write(JSON.stringify({ result, restored: before === slots() }));`;
      const child = spawnSync(TSX, ['--eval', code], { encoding: 'utf8' });
      expect(child.status, child.stderr).toBe(0);
      const { result, restored } = JSON.parse(child.stdout) as {
        result: unknown;
        restored: boolean;
      };
      expect(result).toEqual(expected);
      // Restored means every attribute is back; a retire leaves the realm for replacement.
      if (expected === RESTORED) expect(restored).toBe(true);
    });
  }
});

// ADR-0636 §5: the program that reads `AsyncLocalStorage` pays, not the next one of its realm.
it.each([
  ['the first program that reads it', '', [true, false, true, true]],
  [
    "a realm whose queueMicrotask is its prototype's: the Worker goes",
    'Object.setPrototypeOf(globalThis, { queueMicrotask }); delete globalThis.queueMicrotask;',
    [true, false, false, false],
  ],
  ['one started while another has it', 'asyncLocalStorage();', [true, true, true, true]],
  [
    'one beside an eval, whose code outlives it',
    'asyncContext.evals = true;',
    [true, true, true, false],
  ],
])('AsyncLocalStorage of %s', (_, before, expected) => {
  const code = `import { asyncContext, asyncLocalStorage } from '@riftydev/io/internal';
import { NodeProcess } from './src/builtins/process.ts';
import { captureNodeProcessGlobals } from './src/internal/node-process-globals.ts';
${before}
const generator = Object.getPrototypeOf(async function* () {}).prototype;
const slots = () => [[globalThis, 'queueMicrotask'], [Promise.prototype, 'then'],
  ...['resolve', 'reject', 'all', 'race', 'any', 'try'].map((name) => [Promise, name]),
  ...['next', 'return', 'throw'].map((name) => [generator, name])].map(([target, name]) => Object.getOwnPropertyDescriptor(target, name));
const start = slots();
void globalThis.FormData; // Node's own lazy getter locks a symbol of undici's
const restore = captureNodeProcessGlobals(false, new NodeProcess());
asyncLocalStorage();
const during = asyncContext.active;
${before === '' ? 'Promise.prototype.then = start[1].value; globalThis.queueMicrotask = () => {}; Object.prototype.get = () => {}; Object.prototype.off = 1; Object.prototype.evals = true;' : ''}
const { retire } = restore();
for (const name of ['get', 'off', 'evals']) delete Object.prototype[name];
const back = slots().every((slot, i) => JSON.stringify(slot && Object.keys(slot)) === JSON.stringify(start[i] && Object.keys(start[i])) && Object.keys(start[i] ?? {}).every((key) => slot[key] === start[i][key]));
process.stdout.write(JSON.stringify([during, asyncContext.active, !retire, back]));`;
  const child = spawnSync(TSX, ['--input-type=module', '--eval', code], {
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
    encoding: 'utf8',
  });
  expect(child.stdout, child.stderr).toBe(JSON.stringify(expected));
});

// A page's frames are on beside every program: one that locks a slot keeps the Worker, and the page's servers (ADR-0748).
it.each([
  'Object.freeze(Promise)',
  'Object.freeze(Promise.prototype)',
  'Object.seal(Promise); Object.seal(Promise.prototype)',
  'Object.preventExtensions(Promise); Object.preventExtensions(Promise.prototype)',
  "for (const [target, name] of [[Promise.prototype, 'then'], [Promise, 'resolve']]) Object.defineProperty(target, name, { value: target[name], writable: false, configurable: false })",
  "const { then } = Promise.prototype; Object.defineProperty(Promise.prototype, 'then', { value(...args) { return Reflect.apply(then, this, args); }, writable: false, configurable: false })",
])('a program beside the page that runs %s keeps the realm', (locks) => {
  const code = `import { asyncContext, asyncLocalStorage } from '@riftydev/io/internal';
import { NodeProcess } from './src/builtins/process.ts';
import { captureNodeProcessGlobals } from './src/internal/node-process-globals.ts';
asyncLocalStorage(); asyncContext.evals = true;
void globalThis.FormData; // Node's own lazy getter locks a symbol of undici's
const { queueMicrotask } = globalThis;
const restore = captureNodeProcessGlobals(false, new NodeProcess());
${locks}; globalThis.queueMicrotask = () => {};
const { retire } = restore();
Promise.resolve(globalThis.queueMicrotask === queueMicrotask).then((back) => process.stdout.write(JSON.stringify({ retire, back })));`;
  const child = spawnSync(TSX, ['--input-type=module', '--eval', code], {
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
    encoding: 'utf8',
  });
  expect(child.stdout, child.stderr).toBe(JSON.stringify({ retire: false, back: true }));
});
