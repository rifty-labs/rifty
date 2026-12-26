/**
 * `node:domain`: Node v24.16.0's own `lib/domain.js` over rifty's `events`, the active process and
 * the async context frame (`carryDomains`), which plays `async_hooks`' part. This file, what is beside
 * it and Node's are `node-domain.js` (`tools/publishing/generate-node-domain.mjs`); `index.ts` reads it.
 */
import { NotImplementedError, nodeEventsShared, primordials } from '@riftydev/io';
import type { DomainCallbacks } from '@riftydev/io/internal';
import { nodeError } from '../../internal/node-validators.ts';
import { sameRealmCallbacks } from '../process-bootstrap-identity.ts';
import { exitStateOf, isRiftyProcessExit } from '../process-lifecycle-events.ts';
import { publicNodeProcess } from '../process-public.ts';
import { type Domain, carryDomains } from './domain-context.ts';
import createNodeDomain from './generated/lib-domain.js';
import { forgetNodeDomain } from './index.ts';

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

interface Events {
  init: unknown;
  usingDomains: boolean;
  prototype: { emit: unknown };
}

export function nodeDomain(): object {
  const process = publicNodeProcess() as { domain?: DomainEmitter | null };
  const hooks = exitStateOf(process)?.uncaught;
  const events = nodeEventsShared('events') as unknown as Events;
  const { init, usingDomains } = events;
  const { emit } = events.prototype;
  let enabled = false;
  let changed = (): void => {};
  let accessor: PropertyDescriptor;
  /** The host took `process.domain`'s accessor away after a program; the realm runs the next one. */
  let taken = false;
  /** `new Domain` enables it, as in Node: a program that only loads the module pays nothing. */
  const enable = (hook: DomainCallbacks): void => {
    // One module a realm, as `events`, which it changes; it is over one process. After an `await` of a
    // same-realm child the active process is its parent: no sign of a second one.
    const now = publicNodeProcess();
    if (now !== process && (sameRealmCallbacks(now) || exitStateOf(process)?.terminal))
      throw new NotImplementedError(
        'child_process.same-realm.domain',
        'node:domain belongs to the first process of this realm that loaded it',
      );
    if (taken) {
      taken = false;
      primordials.ObjectDefineProperty(process, 'domain', accessor);
      changed();
    }
    if (hooks === undefined || enabled) return;
    enabled = true;
    const carrier = carryDomains(() => process.domain, isRiftyProcessExit, hook);
    changed = carrier.changed;
    hooks.domains = {
      rejectedIn: carrier.rejectedIn as () => DomainEmitter | null | undefined,
      settle: carrier.settle,
      reset() {
        module._stack.length = 0;
        module.active = process.domain = null;
        taken = true;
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
      ObjectDefineProperty(target: object, name: PropertyKey, descriptor: PropertyDescriptor) {
        const { set } = descriptor;
        if (!set) return primordials.ObjectDefineProperty(target, name, descriptor);
        // `process.domain`'s, the only accessor
        accessor = {
          __proto__: null,
          ...descriptor,
          set(value: unknown) {
            set(value);
            changed();
          },
        } as PropertyDescriptor;
        return primordials.ObjectDefineProperty(target, name, accessor);
      },
    },
    (id) => modules[id],
    process,
  ) as unknown as DomainModule;
  if (hooks !== undefined)
    hooks.domains = {
      rejectedIn: () => undefined,
      settle() {},
      // The host puts `process` back after a program that only loaded the module; the next one's load
      // is a first one again.
      reset() {
        events.init = init;
        events.usingDomains = usingDomains;
        events.prototype.emit = emit;
        hooks.domains = null;
        forgetNodeDomain();
      },
    };
  return module;
}
