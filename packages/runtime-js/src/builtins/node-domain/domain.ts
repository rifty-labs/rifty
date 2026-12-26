/**
 * `node:domain`: Node v24.16.0's own `lib/domain.js` over rifty's `events`, the active process and
 * the async context frame (`carryDomains`), which plays `async_hooks`' part. This file, what is beside
 * it and Node's are `node-domain.js` (`tools/publishing/generate-node-domain.mjs`); `index.ts` reads it.
 */
import { nodeEventsShared, primordials } from '@riftydev/io';
import type { DomainCallbacks } from '@riftydev/io/internal';
import { nodeError } from '../../internal/node-validators.ts';
import { exitStateOf, isRiftyProcessExit } from '../process-lifecycle-events.ts';
import { publicNodeProcess } from '../process-public.ts';
import { type Domain, carryDomains } from './domain-context.ts';
import createNodeDomain from './generated/lib-domain.js';

interface DomainEmitter extends Domain {
  emit(event: 'error', error: unknown): boolean;
}
interface DomainModule {
  _stack: Domain[];
  active: DomainEmitter | null | undefined;
}

const codes = {
  ERR_DOMAIN_CALLBACK_NOT_AVAILABLE: nodeError(
    Error,
    'ERR_DOMAIN_CALLBACK_NOT_AVAILABLE',
    () =>
      'A callback was registered through process.setUncaughtExceptionCaptureCallback(), which is mutually exclusive with using the `domain` module',
  ),
  ERR_DOMAIN_CANNOT_SET_UNCAUGHT_EXCEPTION_CAPTURE: nodeError(
    Error,
    'ERR_DOMAIN_CANNOT_SET_UNCAUGHT_EXCEPTION_CAPTURE',
    () =>
      'The `domain` module is in use, which is mutually exclusive with calling process.setUncaughtExceptionCaptureCallback()',
  ),
};

/** Node's lets a domain nothing else holds be collected; this one holds it as long as its resource. */
class WeakReference {
  readonly #value: unknown;
  constructor(value: unknown) {
    this.#value = value;
  }
  get(): unknown {
    return this.#value;
  }
  incRef(): void {}
  decRef(): void {}
}

export function nodeDomain(): object {
  const process = publicNodeProcess() as { domain?: DomainEmitter | null };
  let own = <T>(value: T): T => value;
  /** `new Domain` enables it, as in Node: a program that only loads the module pays nothing. */
  const enable = (hook: DomainCallbacks): void => {
    const hooks = exitStateOf(process)?.uncaught;
    if (hooks === undefined || hooks.domains !== null) return;
    const carrier = carryDomains(() => process.domain, isRiftyProcessExit, hook);
    own = carrier.own;
    hooks.domains = {
      of: carrier.rejectedIn as (promise: unknown) => DomainEmitter | null | undefined,
      settle: carrier.settle,
      reset() {
        module._stack.length = 0;
        module.active = process.domain = null;
      },
    };
  };
  const modules: Readonly<Record<string, unknown>> = {
    events: nodeEventsShared('events'),
    async_hooks: { createHook: (hook: DomainCallbacks) => ({ enable: () => enable(hook) }) },
    // Node's own native handles call back through it (`MakeCallback`); rifty has none.
    'internal/async_hooks': { useDomainTrampoline() {} },
    'internal/errors': {
      codes: { ...(nodeEventsShared('internal/errors').codes as object), ...codes },
    },
    'internal/util': { WeakReference },
  };
  const module = createNodeDomain(
    {
      __proto__: primordials,
      /** How a domain calls the program: the promise it gives is the domain's. */
      ReflectApply: (fn: (...args: never[]) => unknown, self: unknown, args: unknown[]) =>
        own(primordials.ReflectApply(fn, self, args)),
    },
    (id) => modules[id],
    process,
  ) as unknown as DomainModule;
  return module;
}
