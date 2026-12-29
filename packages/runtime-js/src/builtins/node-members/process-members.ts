/**
 * Port of Node.js v24.16.0 `lib/internal/process/per_thread.js` (`ref`, `unref`), Copyright Node.js contributors, MIT (`generated/node.LICENSE`), and what of `process` refuses by name.
 */
import { NotImplementedError, loadBuiltin } from '@riftydev/io';
import { addonRefusal } from '../../internal/native-addon.ts';
import { nodeError } from '../../internal/node-validators.ts';
import { cpuUsage } from '../cpu-usage.ts';

type Refable = Record<PropertyKey, unknown> | null | undefined;
function call(target: Refable, name: 'ref' | 'unref'): void {
  if (target === null || target === undefined) return;
  const fn = target[Symbol.for(`nodejs.${name}`)] || target[name];
  if (typeof fn === 'function') Reflect.apply(fn, target, []);
}

const MissingArgs = nodeError(
  TypeError,
  'ERR_MISSING_ARGS',
  () => 'process.dlopen needs at least 2 arguments',
);

export const processMembers = {
  ref(maybeRefable: Refable): void {
    call(maybeRefable, 'ref');
  },
  unref(maybeRefable: Refable): void {
    call(maybeRefable, 'unref');
  },
  /** `process.dlopen` (`src/node_binding.cc`): Node's errors, then the refusal of `require`. */
  // biome-ignore lint/complexity/useArrowFunction: Node's takes any number, and `length` is 0.
  dlopen: function (...args: unknown[]): never {
    if (args.length < 2) throw new MissingArgs();
    const [module] = args as [{ exports?: unknown } | null | undefined];
    if ((module?.exports ?? null) === null)
      throw new TypeError('Cannot convert undefined or null to object');
    const filename = String(args[1]);
    let content: Uint8Array;
    try {
      content = (loadBuiltin('fs') as { readFileSync(path: string): Uint8Array }).readFileSync(
        filename,
      );
    } catch (error) {
      const text = `${filename}: ${
        (error as { code?: string }).code === 'EISDIR'
          ? 'cannot read file data: Is a directory'
          : 'cannot open shared object file: No such file or directory'
      }`;
      throw Object.assign(new Error(text), { code: 'ERR_DLOPEN_FAILED' });
    }
    throw addonRefusal(filename, () => content);
  },
  /** libuv's answer where nothing limits the process. */
  availableMemory(): number {
    return (loadBuiltin('os') as { freemem(): number }).freemem();
  },
  /** Every thread of a program is a realm, with its own clock. */
  threadCpuUsage(prevValue: Parameters<typeof cpuUsage>[0]): object {
    try {
      return cpuUsage(prevValue);
    } catch (error) {
      if (!(error instanceof NotImplementedError)) throw error;
      throw new NotImplementedError(
        'process.threadCpuUsage',
        'this host has no clock of a program’s work',
      );
    }
  },
  resourceUsage(): never {
    throw new NotImplementedError(
      'process.resourceUsage',
      'peak memory, page faults and context switches cannot be read here',
    );
  },
};
