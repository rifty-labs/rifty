import { primordials } from '@riftydev/io';
import {
  Console,
  type ConsoleSink,
  globalConsole,
  kIsConsole,
  markConsole,
} from '../builtins/console.ts';
import { setConsoleOutput } from '../builtins/process-stdio-writer.ts';

export type { ConsoleSink };

/** The methods of Node's global console that print (`clear` aside: it never prints a line). */
const METHODS = [
  'log',
  'info',
  'debug',
  'warn',
  'error',
  'dir',
  'dirxml',
  'trace',
  'assert',
  'table',
  'group',
  'groupCollapsed',
  'groupEnd',
  'count',
  'countReset',
  'time',
  'timeEnd',
  'timeLog',
] as const;

const STREAMS = ['_stdout', '_stderr'] as const;

/** A descriptor's own fields alone: a program may have put `value` or `get` on `Object.prototype`. */
const define = (target: object, key: PropertyKey, own: PropertyDescriptor) =>
  Object.defineProperty(target, key, { __proto__: null, ...own } as PropertyDescriptor);

/**
 * Replace the global `console`'s methods with Node's global console writing through `sink`
 * (`globalConsole`), with Node's `console.Console`. Returns a `restore` function to put it back.
 */
export function installConsole(sink: ConsoleSink): () => void {
  const target = console as unknown as Record<string, unknown>;
  const node = globalConsole(sink) as unknown as Record<string, (...args: unknown[]) => unknown>;
  const keys = [...METHODS, ...STREAMS, 'Console', kIsConsole];
  const original = keys.map((key) => Object.getOwnPropertyDescriptor(target, key));
  for (const key of METHODS) {
    target[key] = node[key];
    // Node's are bound to the global object: `group`'s `this.log` is the program's `console.log`.
    node[key] = (...args) =>
      primordials.ReflectApply(target[key] as (...a: unknown[]) => unknown, target, args);
  }
  for (const key of STREAMS)
    define(target, key, Object.getOwnPropertyDescriptor(node, key) as PropertyDescriptor);
  target.Console = Console;
  markConsole(target);
  const output = setConsoleOutput(sink);
  return () => {
    setConsoleOutput(output);
    keys.forEach((key, i) => {
      const own = original[i];
      if (own === undefined) Reflect.deleteProperty(target, key);
      else define(target, key, own);
    });
  };
}
