/** Functions of Node's modules that few programs call, over one file the first use of one reads (ADR-0640). */
import { NotImplementedError, loadBuiltin, netHandles, primordials } from '@riftydev/io';
import { loopTime } from '@riftydev/io/internal';
import { loopHolds } from '../../internal/event-loop-keepalive.ts';
import { nodeStartupOptions } from '../../internal/node-startup-options.ts';
import { ERR_INVALID_ARG_TYPE, nodeError, validators } from '../../internal/node-validators.ts';
import { runtimeProxy } from '../../internal/proxy-identity.ts';
import { inspect } from '../../repl/inspect.ts';
import { nodeMembersOver } from './from-file.ts';
import type { members as contents } from './members.ts';

/** What the file takes from the bundle: `HOST` of the generator names each one's module; `util.ts` adds its own. */
export const host: Record<string, unknown> = {
  NotImplementedError,
  loadBuiltin,
  // `netHandles` is bound as `node:net` is registered.
  netHandles: () => netHandles(),
  primordials,
  loopTime,
  loopHolds,
  nodeStartupOptions,
  ERR_INVALID_ARG_TYPE,
  nodeError,
  validators,
  inspect,
};

type Members = typeof contents;
type AnyFunction = (...args: unknown[]) => unknown;
let file: Members | undefined;
/** What fills the stands whose module nobody used yet. */
const waiting: { [M in keyof Members]?: (() => void)[] } = {};
function members(): Members {
  file ??= nodeMembersOver(host);
  return file;
}

/** Of one program: the realm may run another after it. */
const clusters = new WeakMap<object, object>();
export function cluster(): object {
  const program = nodeStartupOptions();
  const made = clusters.get(program) ?? members().cluster.cluster();
  clusters.set(program, made);
  return made;
}
export const http2Constants = (): object => members().http2.constants;

/** `name` of `module`: the function itself for all a program sees; whatever it does with it opens the file. */
export function late<M extends keyof Members, N extends keyof Members[M]>(
  module: M,
  name: N,
): Members[M][N] {
  let real: AnyFunction | undefined;
  function stand(): void {}
  const fill = (): void => {
    const found = members()[module][name] as AnyFunction;
    (found.prototype ?? stand.prototype).constructor = member;
    Object.setPrototypeOf(stand, Object.getPrototypeOf(found));
    Object.defineProperties(stand, Object.getOwnPropertyDescriptors(found));
    real = found;
  };
  waiting[module] = [...(waiting[module] ?? []), fill];
  // All of the module: an instance of one class leads to another (`mime.params.constructor`).
  const open = (): AnyFunction => {
    const fills = waiting[module] as (() => void)[];
    delete waiting[module];
    for (const each of fills ?? []) each();
    return real as AnyFunction;
  };
  const steps = Reflect as unknown as Record<string, AnyFunction>;
  const member = runtimeProxy(
    stand,
    new Proxy(
      {},
      {
        get:
          (_, step: string) =>
          (_stand: unknown, ...args: unknown[]) => {
            const found = open();
            return steps[step]?.(step === 'apply' || step === 'construct' ? found : stand, ...args);
          },
      },
    ),
  );
  return member as Members[M][N];
}

/** `late` of each name. */
export const lateMembers = <M extends keyof Members>(
  module: M,
  names: string,
): Record<string, unknown> =>
  Object.fromEntries(
    names.split(' ').map((name) => [name, late(module, name as keyof Members[M])]),
  );
