import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runInThisContext } from './index.ts';

// Unit runtime-js/vm-run-in-this-context-offsets, fault matrix: the
// `Error.prepareStackTrace` slot has several writers — guest code and the vm
// offset projection. Each row drives one writer interleaving and asserts the honest
// outcome. The offset frame oracle is Node v24.16.0 (evidence §P1 row N and
// parity case vm/run-in-this-context-offsets `deferred-line2`).

const LATE_SOURCE = '(function outer() {\n  return function inner() { throw new Error("late") } })';
const LATE_OPTIONS = { filename: '/virtual/late.js', lineOffset: 2, columnOffset: -4 };
const LATE_FRAME = '/virtual/late.js:4:35';
function lateInner(): () => void {
  const outer = runInThisContext(LATE_SOURCE, LATE_OPTIONS) as () => () => void;
  return outer();
}

function lateFrame(fn: () => void): string {
  try {
    fn();
  } catch (error) {
    return (
      /\/virtual\/late\.js(?::-?\d+){0,2}/.exec(String((error as Error).stack))?.[0] ?? 'missing'
    );
  }
  return 'no-throw';
}

let savedHook: PropertyDescriptor | undefined;

beforeEach(() => {
  savedHook = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace');
});

afterEach(() => {
  if (savedHook) Object.defineProperty(Error, 'prepareStackTrace', savedHook);
  else Reflect.deleteProperty(Error, 'prepareStackTrace');
});

describe('vm offset projection shares the stack hook slot', () => {
  it('a formatter that bypasses the hook never shows a plausible wrong position; the next offset script projects again', () => {
    const inner = lateInner();
    Reflect.deleteProperty(Error, 'prepareStackTrace');

    let bypassed = '';
    try {
      inner();
    } catch (error) {
      bypassed = String((error as Error).stack);
    }
    // Unshifted `/virtual/late.js:2:39` would be a provenance lie.
    expect(bypassed).toContain('Error: late');
    expect(bypassed).not.toMatch(/\/virtual\/late\.js:\d/);

    runInThisContext('0', { filename: '/virtual/reinstall.js', lineOffset: 1 });
    expect(lateFrame(inner)).toBe(LATE_FRAME);
  });

  it('an error formatted inside a stack hook bypasses the owner without a plausible wrong position', () => {
    const inner = lateInner();
    let nested = '';
    Error.prepareStackTrace = (error: Error) => {
      try {
        inner();
      } catch (innerError) {
        nested = String((innerError as Error).stack);
      }
      return String(error);
    };
    void new Error('outer').stack;
    (Error as { prepareStackTrace?: unknown }).prepareStackTrace = undefined;

    expect(nested).toContain('Error: late');
    expect(nested).not.toMatch(/\/virtual\/late\.js:\d/);
    expect(lateFrame(inner)).toBe(LATE_FRAME);
  });

  it('a zero-offset filename shaped like an offset identity is never read back as offsets', () => {
    lateInner();
    const filename = 'rifty-vm://5/5/x.js';
    let stack = '';
    try {
      runInThisContext('throw new Error("id")', { filename });
    } catch (error) {
      stack = String((error as Error).stack);
    }
    expect(stack).toContain(`${filename}:1:7`);
  });

  it('a hook chaining to the hook it read never projects a CallSite twice', () => {
    lateInner();
    const read = Error.prepareStackTrace as (error: Error, sites: unknown) => unknown;
    Error.prepareStackTrace = (error, sites) => read(error, sites);
    let stack = '';
    try {
      runInThisContext('throw new Error("id")', { filename: 'rifty-vm://5/5/x.js' });
    } catch (error) {
      stack = String((error as Error).stack);
    } finally {
      Error.prepareStackTrace = read;
    }
    // Projected again, the identity-shaped name would decode to `x.js:6:12`.
    expect(stack).toContain('rifty-vm://5/5/x.js:1:7');
  });

  it('re-assigning the hook read after an offset script reads back the same value', () => {
    const inner = lateInner();
    const read = Error.prepareStackTrace;
    Error.prepareStackTrace = read;
    expect(Error.prepareStackTrace).toBe(read);
    expect(lateFrame(inner)).toBe(LATE_FRAME);
  });
});
