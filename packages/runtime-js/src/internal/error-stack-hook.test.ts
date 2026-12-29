import { spawnSync } from 'node:child_process';
import { realmRecord } from '@riftydev/io';
import { STACK_HOOK_OWNER, kIsNodeError } from '@riftydev/io/errors';
import { describe, expect, it } from 'vitest';
import url from '../builtins/url.ts';
import {
  captureStackHook,
  endlessScriptURL,
  formatStackTrace,
  installRealmStackHook,
  installStackProjection,
  isStackProjectionOf,
  noteContextHook,
  readPrepareStackTrace,
  scriptText,
  setEndlessText,
  setModuleFrames,
  setScriptFrames,
  thrownPlace,
} from './error-stack-hook.ts';

// ADR-0581. A realm that has the slot (Node's, the in-process host; here
// vitest's hook on top of it) is left as it is. The default's text against
// live Node's `ErrorPrepareStackTrace` in a fresh `node -e` (the test realm's
// slot is vitest's, not Node's); frames are the carriers' (node-file rows).

const ROWS = `class Late extends Error { constructor() { super(); this.message = 'late'; } }
const caught = (fn) => { try { fn(); } catch (e) { return e; } };
module.exports = [new Error('x'), new Late(), new RangeError(), { name: 'N', message: 'm', code: 'C' }, { name: '', message: '' }, caught(() => require('url').format(1))];`;

function nodeHeaders(): string[] {
  const code = `${ROWS}\nprocess.stdout.write(JSON.stringify(module.exports.map((e) => Error.prepareStackTrace(e, []))));`;
  const child = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' });
  expect(child.status, child.stderr).toBe(0);
  return JSON.parse(child.stdout) as string[];
}

function riftyRows(): object[] {
  const module = { exports: [] as object[] };
  const require = (id: string) => {
    if (id !== 'url') throw new Error(id);
    return url;
  };
  new Function('module', 'require', ROWS)(module, require);
  return module.exports;
}

describe('installRealmStackHook in a realm that has the slot', () => {
  it('keeps the descriptor and value', () => {
    const before = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace');
    expect(before).toBeDefined();
    installRealmStackHook();
    expect(Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace')).toEqual(before);
  });
});

describe("the realm default's header equals live Node's ErrorPrepareStackTrace", () => {
  it('errors, objects and a rifty copy of Node errors (`Name [CODE]: message`)', () => {
    const rifty = riftyRows().map((error) => formatStackTrace(error, []));
    expect(rifty).toEqual(nodeHeaders());
    expect(rifty.at(-1)).toBe(
      'TypeError [ERR_INVALID_ARG_TYPE]: The "urlObject" argument must be one of type object or string. Received type number (1)',
    );
  });
});

describe("the realm default's text of what a program hands it", () => {
  it('a trace of its own: a missing frame is empty, as `join` writes it (Node)', () => {
    const trace = [null, undefined, 3, 'x'];
    expect(formatStackTrace(new Error('s'), trace)).toBe(
      'Error: s\n    at \n    at \n    at 3\n    at x',
    );
  });

  it('frames a frame adds are not read, a symbol is no text, as `join` has it (Node)', () => {
    const trace: unknown[] = [{ toString: () => `one${trace.push('two') > 2 ? '!' : ''}` }];
    expect(formatStackTrace(new Error('s'), trace)).toBe('Error: s\n    at one');
    expect(() => formatStackTrace(new Error('s'), [Symbol('guest')])).toThrow(TypeError);
  });

  it("a message that holds the loader's own mark stays: nothing was rewritten", () => {
    setModuleFrames('/p/plain.js', '/p/plain.js', "module.exports = 'x';", 80, []);
    const error = new Error('ªc.r;abc');
    formatStackTrace(error, []);
    expect(error.message).toBe('ªc.r;abc');
  });
});

// A production realm can hold two bundles' copies of these modules (kernel worker + node-entry).
describe('a second module copy in the same realm', () => {
  it('reads the same kIsNodeError', async () => {
    const specifier = '../../../io/src/errors.ts?second-copy';
    const copy = (await import(/* @vite-ignore */ specifier)) as {
      kIsNodeError: symbol;
    };
    expect(copy.kIsNodeError).toBe(kIsNodeError);
  });

  it("delegates to the first copy's owner (ADR-0450 accessor installed by either)", async () => {
    const before = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace');
    const specifier = './error-stack-hook.ts?second-copy';
    const copy = (await import(/* @vite-ignore */ specifier)) as {
      readPrepareStackTrace: () => unknown;
    };
    try {
      expect(installStackProjection()).toBe(true);
      const hook = () => 'hook';
      Error.prepareStackTrace = hook;
      expect(Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace')?.get).toBeTypeOf(
        'function',
      );
      expect(copy.readPrepareStackTrace()).toBe(hook);
      expect(readPrepareStackTrace()).toBe(hook);
    } finally {
      if (before) Object.defineProperty(Error, 'prepareStackTrace', before);
    }
  });
});

// What it is for against Node: parity `vm/context-stack-hook-let-go`.
describe("a `vm` context's hook", () => {
  const slot = () => Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace');
  const own = () => 'program';
  const its = () => 'context';
  const context = {};
  const withHooks = (test: () => void) => () => {
    const before = slot();
    try {
      installStackProjection();
      Reflect.set(Error, 'prepareStackTrace', undefined);
      test();
    } finally {
      if (before) Object.defineProperty(Error, 'prepareStackTrace', before);
    }
  };
  const setByContext = () => {
    noteContextHook(context, its);
    Error.prepareStackTrace = its;
  };

  it(
    'is the one the slot stands for',
    withHooks(() => {
      expect(thrownPlace(new Error('x'))).toBeDefined();
      setByContext();
      expect(thrownPlace(new Error('x'))).toBeUndefined();
      expect(readPrepareStackTrace()).toBe(its);
      expect(isStackProjectionOf(slot(), its)).toBe(true);
    }),
  );

  it(
    'is given back with what was captured',
    withHooks(() => {
      Error.prepareStackTrace = own;
      setByContext();
      for (const change of [own, () => 'another']) {
        const giveBack = captureStackHook();
        Error.prepareStackTrace = change;
        expect(readPrepareStackTrace()).toBe(change);
        expect(giveBack()).toBe(true);
        expect(readPrepareStackTrace()).toBe(its);
      }
    }),
  );

  it(
    'is not given back where the program had put its own property',
    withHooks(() => {
      setByContext();
      Object.defineProperty(Error, 'prepareStackTrace', {
        value: own,
        writable: true,
        configurable: true,
      });
      const giveBack = captureStackHook();
      installStackProjection();
      giveBack();
      expect(readPrepareStackTrace()).toBe(own);
    }),
  );
});

// Fault (review round 1, N1): a guest holding the registry key gets only what `Error` and
// `vm` already give it — the published owner is frozen and takes no caller-supplied code.
describe('the published owner, as a guest reaches it', () => {
  it('is frozen and ignores an injected projection', () => {
    const before = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace');
    const reached = Reflect.get(realmRecord, STACK_HOOK_OWNER) as Record<string, unknown> & {
      installProjection: (poison: unknown) => boolean;
    };
    try {
      expect(Object.isFrozen(reached)).toBe(true);
      expect(Reflect.set(reached, 'installProjection', () => true)).toBe(false);
      expect(Reflect.set(reached, 'format', () => 'poison')).toBe(false);
      expect(
        reached.installProjection(() => {
          throw new Error('poison');
        }),
      ).toBe(true);
      Reflect.set(Error, 'prepareStackTrace', undefined);
      expect(formatStackTrace(new Error('x'), [])).toBe('Error: x');
      expect(typeof new Error('y').stack).toBe('string');
    } finally {
      if (before) Object.defineProperty(Error, 'prepareStackTrace', before);
    }
  });
});

// V8 compiles a text again when the name after it is new: a program that runs one script many times pays.
describe('endlessScriptURL', () => {
  const run = (url: string, text: string): string => {
    const own = endlessScriptURL(url, text);
    setEndlessText(own, text);
    return own;
  };

  it('gives a text run again under a taken name the name it had', () => {
    expect(run('/names/a.js', 'first')).toBe('/names/a.js');
    const second = run('/names/a.js', 'second');
    const third = run('/names/a.js', 'third');
    expect(new Set(['/names/a.js', second, third]).size).toBe(3);
    expect([scriptText(second), scriptText(third)]).toEqual(['second', 'third']);
    expect(run('/names/a.js', 'second')).toBe(second);
    expect(run('/names/a.js', 'first')).toBe('/names/a.js');
  });

  it('does not take the name the text has for another file', () => {
    run('/names/b.js', 'first');
    run('/names/c.js', 'first');
    const ofB = run('/names/b.js', 'both');
    const ofC = run('/names/c.js', 'both');
    expect(ofB).toContain('b.js');
    expect(ofC).toContain('c.js');
  });

  it('forgets the name and the columns with the text', () => {
    run('/names/d.js', 'first');
    const own = run('/names/d.js', 'forgotten');
    const { shifted } = Reflect.get(realmRecord, STACK_HOOK_OWNER) as {
      shifted: Map<string, unknown>;
    };
    setScriptFrames(own, 'forgotten', [1, 5, 2]);
    expect(shifted.has(own)).toBe(true);
    run('/names/large.js', 'x'.repeat(1 << 24));
    expect(scriptText(own)).toBeUndefined();
    expect(shifted.has(own)).toBe(false);
    expect(run('/names/d.js', 'forgotten')).not.toBe(own);
  });
});
