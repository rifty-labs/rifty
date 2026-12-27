import { expect, it } from 'vitest';
import { parsePackageConfig } from './package-config.ts';

/** Replaces every method of the built-ins a reading could call; `run`'s answer and what it called. */
function replaced<T>(run: () => T): { value: T; called: string[] } {
  const { apply, ownKeys } = Reflect;
  const { defineProperty, getOwnPropertyDescriptor } = Object;
  const called: string[] = [];
  const undo: (() => void)[] = [];
  let on = false;
  for (const [name, object] of Object.entries({
    Array,
    'Array.prototype': Array.prototype,
    'ArrayIterator.prototype': Object.getPrototypeOf([][Symbol.iterator]()),
    JSON,
    'Map.prototype': Map.prototype,
    Object,
    'Object.prototype': Object.prototype,
    'RegExp.prototype': RegExp.prototype,
    'String.prototype': String.prototype,
    'TextDecoder.prototype': TextDecoder.prototype,
  }))
    for (const key of ownKeys(object)) {
      const own = getOwnPropertyDescriptor(object, key);
      const method = own?.value;
      if (!own?.configurable || typeof method !== 'function' || key === 'constructor') continue;
      undo[undo.length] = () => defineProperty(object, key, own);
      defineProperty(object, key, {
        ...own,
        value(this: unknown, ...args: unknown[]) {
          if (on) called[called.length] = `${name}.${String(key)}`;
          return apply(method, this, args);
        },
      });
    }
  // What reading a character past the end of a text calls.
  for (let i = 0; i < 9; i++) {
    undo[undo.length] = () => Reflect.deleteProperty(String.prototype, i);
    defineProperty(String.prototype, i, {
      configurable: true,
      get() {
        if (on) called[called.length] = `String.prototype[${i}]`;
        return '{';
      },
    });
  }
  try {
    on = true;
    const value = run();
    on = false;
    return { value, called };
  } finally {
    on = false;
    for (let i = 0; i < undo.length; i++) undo[i]?.();
  }
}

it.each([
  ['whole', '{"name":"app","type":"module","main":"a.js"}', {}],
  ['read past a trailing comma', '{"scripts":{"a":[1,],},"name":"app"}', { type: undefined }],
  [
    'with exports read past one',
    '{"scripts":{"a":[1,],},"exports":{".":"./a.js"},"imports":{"#a":"./b.js"}}',
    { type: undefined, exports: { '.': './a.js' }, imports: { '#a': './b.js' } },
  ],
])('a package.json %s is read without a method the program may have replaced', (_, text, own) => {
  const bytes = new TextEncoder().encode(text);
  const { value, called } = replaced(() => {
    const { exports, imports, type } = parsePackageConfig(bytes, '/app/package.json');
    return { exports, imports, type };
  });
  expect(called).toEqual([]);
  expect(value).toEqual({ exports: undefined, imports: undefined, type: 'module', ...own });
});

it('a package.json Node refuses is refused without one', () => {
  const bytes = new TextEncoder().encode('{"name":');
  const { value, called } = replaced(() => {
    try {
      return parsePackageConfig(bytes, '/app/package.json');
    } catch (error) {
      return error;
    }
  });
  expect(called).toEqual([]);
  expect(value).toMatchObject({
    code: 'ERR_INVALID_PACKAGE_CONFIG',
    message: 'Invalid package config /app/package.json.',
  });
});
