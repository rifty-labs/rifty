import { primordials } from '@riftydev/io';
import { type ConsoleSink, globalConsole } from '../builtins/console.ts';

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

/**
 * Replace the global `console`'s methods with Node's global console writing through `sink`
 * (`globalConsole`). Returns a `restore` function to put back the original methods.
 */
export function installConsole(sink: ConsoleSink): () => void {
  const target = console as unknown as Record<string, unknown>;
  const node = globalConsole(sink) as unknown as Record<string, (...args: unknown[]) => unknown>;
  const original = METHODS.map((key) => target[key]);
  for (const key of METHODS) {
    target[key] = node[key];
    // Node's are bound to the global object: `group`'s `this.log` is the program's `console.log`.
    node[key] = (...args) =>
      primordials.ReflectApply(target[key] as (...a: unknown[]) => unknown, target, args);
  }
  return () => {
    METHODS.forEach((key, i) => {
      target[key] = original[i];
    });
  };
}
