/** Functions of Node's modules that few programs call, over one file the first use of one reads (ADR-0640). */
import {
  NO_OWN_TLS,
  NotImplementedError,
  checkSecureContext,
  deferTick,
  loadBuiltin,
  netHandles,
  primordials,
} from '@riftydev/io';
import { asyncContext, loopTime } from '@riftydev/io/internal';
import { Parser } from 'acorn';
import { errorSites } from '../../internal/error-stack-hook.ts';
import { loopHolds } from '../../internal/event-loop-keepalive.ts';
import { nodeStartupOptions } from '../../internal/node-startup-options.ts';
import { ERR_INVALID_ARG_TYPE, nodeError, validators } from '../../internal/node-validators.ts';
import { runtimeProxy } from '../../internal/proxy-identity.ts';
import { installMark, markOf } from '../../module-loader/async-context-rewrite.ts';
import { coverage } from '../../module-loader/coverage-edits.ts';
import { inspect } from '../../repl/inspect.ts';
import { cpuUsage } from '../cpu-usage.ts';
import { nodeMembersOver } from './from-file.ts';
import type { members as contents } from './members.ts';

/** What the file takes from the bundle: `HOST` of the generator names each one's module; `util.ts` adds its own. */
export const host: Record<string, unknown> = {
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
  primordials,
  loopTime,
  errorSites,
  loopHolds,
  nodeStartupOptions,
  ERR_INVALID_ARG_TYPE,
  nodeError,
  validators,
  inspect,
  cpuUsage,
};

type Members = typeof contents;
type AnyFunction = (...args: unknown[]) => unknown;
let file: Members | undefined;
function members(): Members {
  file ??= nodeMembersOver(host);
  return file;
}

/** A new one for each program of a realm: `installNodeStartupOptions` has the registry forget it. */
export const cluster = (): object => members().cluster.cluster();

/**
 * `names` of `module`, functions one factory call hands out: each the function itself for all a program
 * sees; whatever it does with one opens the file, for all of them (an instance of one class leads to
 * another: `mime.params.constructor`).
 */
export function lateMembers<M extends keyof Members>(
  module: M,
  names: string,
): Record<string, unknown> {
  const fills: ((from: Members[M]) => void)[] = [];
  const open = (): void => {
    const from = members()[module]; // a file that did not come leaves them waiting: the next use asks again
    for (const fill of fills.splice(0)) fill(from);
  };
  return Object.fromEntries(names.split(' ').map((name) => [name, late(name, fills, open)]));
}

function late<From>(name: string, fills: ((from: From) => void)[], open: () => void): AnyFunction {
  let real: AnyFunction | undefined;
  function stand(): void {}
  fills.push((from) => {
    const found = from[name as keyof From] as AnyFunction;
    (found.prototype ?? stand.prototype).constructor = member;
    Object.setPrototypeOf(stand, Object.getPrototypeOf(found));
    Object.defineProperties(stand, Object.getOwnPropertyDescriptors(found));
    real = found;
  });
  const steps = Reflect as unknown as Record<string, AnyFunction>;
  const member = runtimeProxy(
    stand,
    new Proxy(
      {},
      {
        get:
          (_, step: string) =>
          (_stand: unknown, ...args: unknown[]) => {
            open();
            return steps[step]?.(step === 'apply' || step === 'construct' ? real : stand, ...args);
          },
      },
    ),
  );
  return member as AnyFunction;
}
