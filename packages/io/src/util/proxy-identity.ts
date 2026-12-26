import { realmRecord } from '../realm-record.ts';

export interface ProxyIdentity {
  /** The realm's recording `Proxy`, whatever a guest puts on the global later. */
  readonly Proxy: ProxyConstructor;
  isProxy(value: unknown): boolean;
  record(value: object, isProxy: boolean): void;
  /** A guest Proxy's target (`null` once revoked: V8 reads `[[ProxyTarget]]`); else `undefined`. */
  targetOf(value: unknown): object | null | undefined;
  /** Its `[target, handler]`, by the same rule. */
  detailsOf(value: unknown): readonly [target: object, handler: object] | null | undefined;
  wrap<T extends object>(target: T, handler: ProxyHandler<T>): T;
}

/** Self-contained: the same bootstrap also runs inside a fresh QuickJS realm. */
export function createProxyIdentity(): ProxyIdentity {
  const kinds = new WeakMap<object, boolean>();
  // `[target, handler]`: a live Proxy holds both. Weakly where it can be revoked: kept alive then, it
  // must keep neither (V8 drops both).
  const details = new WeakMap<object, readonly [object, object]>();
  const revocables = new WeakMap<object, readonly [WeakRef<object>, WeakRef<object>]>();
  const WeakRefCtor = WeakRef;
  const deref = WeakRef.prototype.deref;
  const isArray = Array.isArray;
  const Original = globalThis.Proxy;
  const defineProperty = Object.defineProperty;
  const gopd = Object.getOwnPropertyDescriptor;
  const freeze = Object.freeze;
  const apply = Reflect.apply;
  const construct = Reflect.construct;
  const get = WeakMap.prototype.get;
  const set = WeakMap.prototype.set;
  const record = (value: object, proxy: boolean): void => {
    apply(set, kinds, [value, proxy]);
  };
  const revocable = new Original(Original.revocable, {
    apply(original, self, args) {
      const pair = apply(original, self, args) as { proxy: object; revoke: () => void };
      record(pair.proxy, true);
      const refs = [new WeakRefCtor(args[0] as object), new WeakRefCtor(args[1] as object)];
      apply(set, revocables, [pair.proxy, refs]);
      return pair;
    },
  });
  defineProperty(Original, 'revocable', {
    __proto__: null,
    ...gopd(Original, 'revocable'),
    value: revocable,
  } as PropertyDescriptor);
  globalThis.Proxy = new Original(Original, {
    construct(original, args, newTarget) {
      const proxy = construct(original, args, newTarget) as object;
      record(proxy, true);
      apply(set, details, [proxy, [args[0], args[1]]]);
      return proxy;
    },
  });
  const detailsOf = (value: unknown): readonly [object, object] | null | undefined => {
    const live = apply(get, details, [value]) as readonly [object, object] | undefined;
    if (live !== undefined) return live;
    const refs = apply(get, revocables, [value]) as
      | readonly [WeakRef<object>, WeakRef<object>]
      | undefined;
    if (refs === undefined) return undefined;
    // `IsArray` throws on a revoked Proxy and runs no trap on a live one.
    try {
      isArray(value);
    } catch {
      return null;
    }
    return [apply(deref, refs[0], []) as object, apply(deref, refs[1], []) as object];
  };
  return freeze({
    Proxy: globalThis.Proxy,
    isProxy(value: unknown): boolean {
      return (
        ((typeof value === 'object' && value !== null) || typeof value === 'function') &&
        apply(get, kinds, [value]) === true
      );
    },
    record,
    targetOf(value: unknown): object | null | undefined {
      const found = detailsOf(value);
      if (!found) return found;
      return found[0];
    },
    detailsOf,
    wrap<T extends object>(target: T, handler: ProxyHandler<T>): T {
      return new Original(target, handler);
    },
  });
}

const key = Symbol.for('rifty.proxy-identity');
const realm = realmRecord as Record<symbol, ProxyIdentity | undefined>;
const defineProperty = Object.defineProperty;
const NativeProxy = globalThis.Proxy;

/** Infrastructure wrappers represent their target, not a guest-created Proxy. */
export function runtimeProxy<T extends object>(target: T, handler: ProxyHandler<T>): T {
  const identity = realm[key];
  return identity === undefined ? new NativeProxy(target, handler) : identity.wrap(target, handler);
}

export function proxyIdentity(): ProxyIdentity {
  const existing = realm[key];
  if (existing !== undefined) return existing;
  const identity = createProxyIdentity();
  defineProperty(realm, key, { __proto__: null, value: identity } as PropertyDescriptor);
  return identity;
}

/** The realm's identity if bootstrapped; never installs one. */
export function installedProxyIdentity(): ProxyIdentity | undefined {
  return realm[key];
}
