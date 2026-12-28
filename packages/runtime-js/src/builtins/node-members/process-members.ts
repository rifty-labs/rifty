/**
 * Port of Node.js v24.16.0 `lib/internal/process/per_thread.js` (`ref`, `unref`), Copyright Node.js contributors, MIT (`generated/node.LICENSE`), and what of `process` refuses by name.
 */
import { NotImplementedError, loadBuiltin } from '@riftydev/io';
import { cpuUsage } from '../cpu-usage.ts';

type Refable = Record<PropertyKey, unknown> | null | undefined;
function call(target: Refable, name: 'ref' | 'unref'): void {
  if (target === null || target === undefined) return;
  const fn = target[Symbol.for(`nodejs.${name}`)] || target[name];
  if (typeof fn === 'function') Reflect.apply(fn, target, []);
}

export const processMembers = {
  /** No listener hears it. */
  abort(): void {
    if (!(loadBuiltin('worker_threads') as { isMainThread: boolean }).isMainThread)
      throw Object.assign(new TypeError('process.abort() is not supported in workers'), {
        code: 'ERR_WORKER_UNSUPPORTED_OPERATION',
      });
    const process = loadBuiltin('process') as unknown as NodeJS.Process;
    process.removeAllListeners('SIGABRT');
    process.kill(process.pid, 'SIGABRT');
  },
  ref(maybeRefable: Refable): void {
    call(maybeRefable, 'ref');
  },
  unref(maybeRefable: Refable): void {
    call(maybeRefable, 'unref');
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
