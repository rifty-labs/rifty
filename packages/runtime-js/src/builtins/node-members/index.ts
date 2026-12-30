/** Functions of Node's modules that few programs call, over one file the first use of one reads (ADR-0640). */
import {
  NO_OWN_TLS,
  NotImplementedError,
  checkSecureContext,
  deferTick,
  loadBuiltin,
  netHandles,
  nodeInternals,
  primordials,
} from '@riftydev/io';
import { asyncContext, loopTime } from '@riftydev/io/internal';
import { Parser } from 'acorn';
import { errorSites } from '../../internal/error-stack-hook.ts';
import { loopHolds } from '../../internal/event-loop-keepalive.ts';
import { addonRefusal } from '../../internal/native-addon.ts';
import { nodeStartupOptions } from '../../internal/node-startup-options.ts';
import { ERR_INVALID_ARG_TYPE, nodeError, validators } from '../../internal/node-validators.ts';
import { withCode } from '../../internal/primordial-error.ts';
import { runtimeProxy } from '../../internal/proxy-identity.ts';
import { spawnSyncBinding } from '../../internal/spawn-methods.ts';
import { installMark, markOf } from '../../module-loader/async-context-rewrite.ts';
import { coverage } from '../../module-loader/coverage-edits.ts';
import { inspect } from '../../repl/inspect.ts';
import type { CoveredProcess } from '../../v8-coverage/process.ts';
import { cpuUsage } from '../cpu-usage.ts';
import { nodeMembersOver } from './from-file.ts';
import type { members as contents } from './members.ts';

/** What the file takes from the bundle: `HOST` of the generator names each one's module; `util.ts` adds its own. */
export const host: Record<string, unknown> = {
  addonRefusal,
  NO_OWN_TLS,
  NotImplementedError,
  deferTick,
  loadBuiltin,
  asyncContext,
  Parser,
  installMark,
  markOf,
  coverage,
  // Net's, bound as it is registered: a program may have opened the file before.
  checkSecureContext: (options: Record<string, unknown>) => checkSecureContext(options),
  netHandles: () => netHandles(),
  nodeInternals,
  primordials,
  loopTime,
  errorSites,
  loopHolds,
  nodeStartupOptions,
  ERR_INVALID_ARG_TYPE,
  nodeError,
  validators,
  withCode,
  spawnSyncBinding,
  inspect,
  cpuUsage,
};

type Members = typeof contents;
type AnyFunction = (...args: unknown[]) => unknown;
// Taken now: a program may have replaced its own before the first use of one opens the file.
const { getOwnPropertyDescriptors, defineProperties, getPrototypeOf, setPrototypeOf } = Object;
const steps = Object.fromEntries(
  Reflect.ownKeys(Reflect).map((step) => [step, Reflect[step as keyof typeof Reflect]]),
) as unknown as Record<string, AnyFunction> & Pick<typeof Reflect, 'apply'>;
let file: Members | undefined;
export function nodeMembers(): Members {
  file ??= nodeMembersOver(host);
  return file;
}

/** For the start of `prisma`. */
export const prismaEngines = () => nodeMembers().namePrismaEngines;

export const coverProcess = (process: CoveredProcess): void => nodeMembers().coverProcess(process);
/** A new one for each program of a realm: `installNodeStartupOptions` has the registry forget it. */
export const cluster = (): object => nodeMembers().cluster.cluster();
export const missingExportError: Members['missingExportError'] = (...asked) =>
  nodeMembers().missingExportError(...asked);

/**
 * `names` of what `take` finds in the file, functions one factory call hands out: each the function itself for all a program
 * sees; whatever it does with one opens the file, for all of them (an instance of one class leads to
 * another: `mime.params.constructor`). `arrow`: Node's are arrow functions, without a `prototype`.
 */
export const lateMembers = <From extends object>(
  take: (all: Members) => From,
  names: string,
  arrow = false,
): Record<string, unknown> => lateFrom(() => take(nodeMembers()), names, { arrow });

interface Late {
  readonly arrow?: boolean;
  /** Answers a `new` without the file, or not. */
  readonly early?: (args: unknown[], make: () => object) => object | undefined;
}

/** The same over another file: `read` opens it. */
export function lateFrom<From>(
  read: () => From,
  names: string,
  how: Late = {},
): Record<string, unknown> {
  const fills: ((from: From) => void)[] = [];
  const open = (): void => {
    if (fills.length === 0) return;
    const from = read(); // a file that did not come leaves them waiting: the next use asks again
    for (let i = 0; i < fills.length; i++) fills[i]?.(from);
    fills.length = 0;
  };
  return Object.fromEntries(names.split(' ').map((name) => [name, late(name, fills, open, how)]));
}

function late<From>(
  name: string,
  fills: ((from: From) => void)[],
  open: () => void,
  { arrow, early }: Late,
): AnyFunction {
  let real: AnyFunction | undefined;
  function called(): void {}
  const stand: AnyFunction = arrow ? () => {} : called;
  fills.push((from) => {
    const found = from[name as keyof From] as AnyFunction;
    const prototype = found.prototype ?? stand.prototype;
    if (prototype) prototype.constructor = member;
    setPrototypeOf(stand, getPrototypeOf(found));
    defineProperties(stand, getOwnPropertyDescriptors(found));
    real = found;
  });
  const member = runtimeProxy(
    stand,
    new Proxy(
      {},
      {
        get:
          (_, step: string) =>
          // One frame of its own on the way to a call: `getCallSites` drops as many.
          (...args: unknown[]) => {
            const light =
              step === 'construct' &&
              !real &&
              early?.(args[1] as unknown[], () => {
                open();
                args[0] = real;
                return steps.apply(steps.construct as AnyFunction, undefined, args) as object;
              });
            if (light) return light;
            open();
            if (step === 'apply' || step === 'construct') args[0] = real;
            return steps.apply(steps[step] as AnyFunction, undefined, args);
          },
      },
    ),
  );
  return member as AnyFunction;
}
