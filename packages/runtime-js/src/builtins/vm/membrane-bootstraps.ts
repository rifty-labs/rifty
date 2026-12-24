/** Guest sources the membrane evaluates once per context: closures guest code cannot reach. */

/**
 * Guest id registry as an UNREACHABLE closure. Evaluates to a function that maps
 * each guest object → a stable numeric id via a private `WeakMap`. The host
 * RETAINS the returned function handle and NEVER `setProp`s it onto the guest
 * global, so guest code cannot reach `m`/the function — it cannot pre-seed an id,
 * read the registry, or influence host-origin identity. (Contrast: the prior
 * `globalThis[Symbol.for('rifty.vm.idOf')]` form was reachable + writable from
 * guest, re-enabling forgery.)
 */
export const ID_REGISTRY_BOOTSTRAP = `
(() => {
  const m = new WeakMap();
  let next = 0;
  return (o) => {
    let id = m.get(o);
    if (id === undefined) { id = ++next; m.set(o, id); }
    return id;
  };
})();
`;

/**
 * Guest-side exotic rebrand helper as an UNREACHABLE closure (like the id
 * registry). Given `(value, kindName)` it sets `value`'s [[Prototype]] to a
 * null-based FLAT proto carrying that kind's prototype-chain methods (own
 * descriptors, subclass wins, excluding Object.prototype + `constructor`). Result:
 * a host exotic seeded INTO the guest has `instanceof guestCtor` FALSE (the flat
 * proto is NOT the guest intrinsic prototype) but brand/methods/data faithful (the
 * methods + `Symbol.toStringTag`/`Symbol.iterator` operate on the REAL guest exotic
 * backing's internal slot) — symmetric with the OUT host-side mirror + Node's
 * cross-realm IN behavior. Protos are cached per kind. The closure is retained
 * host-side and NEVER exposed on the guest global (guest code cannot reach it).
 */
export const EXOTIC_REBRAND_BOOTSTRAP = `
(() => {
  const cache = new Map();
  const flatProtoFor = (kind) => {
    let fp = cache.get(kind);
    if (fp) return fp;
    fp = Object.create(null);
    const proto = globalThis[kind] && globalThis[kind].prototype;
    for (let p = proto; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
      for (const n of Object.getOwnPropertyNames(p)) {
        if (n === 'constructor') continue;
        if (Object.prototype.hasOwnProperty.call(fp, n)) continue;
        Object.defineProperty(fp, n, Object.getOwnPropertyDescriptor(p, n));
      }
      for (const s of Object.getOwnPropertySymbols(p)) {
        if (Object.prototype.hasOwnProperty.call(fp, s)) continue;
        Object.defineProperty(fp, s, Object.getOwnPropertyDescriptor(p, s));
      }
    }
    cache.set(kind, fp);
    return fp;
  };
  return (value, kind) => { Object.setPrototypeOf(value, flatProtoFor(kind)); return value; };
})();
`;

/**
 * Guest-side rebrand for an INBOUND plain object / array seed (T19 fix), the MIRROR
 * of `EXOTIC_REBRAND_BOOTSTRAP` but walking the FULL prototype chain INCLUDING
 * `Object.prototype`. A host array/object seen in the guest must (Node oracle):
 * carry its prototype METHODS (`arr.map`/`join`, `obj.hasOwnProperty`) yet fail
 * `instanceof Array`/`Object` (its proto is cross-realm, not the guest intrinsic).
 * A null proto (the old sever-to-null seed) satisfied `instanceof` FALSE but STRIPPED
 * the methods — the bug this closure fixes. We give the seed a null-based FLAT proto
 * carrying the kind's whole method chain (Array methods + Object methods for an
 * array; Object methods for an object), so methods resolve, `Array.isArray` stays
 * TRUE (a real `newArray` brand, proto-independent), and `instanceof` is FALSE (the
 * flat proto is NOT `Array.prototype`/`Object.prototype`). Retained host-side, never
 * exposed on the guest global (no-forgery discipline, like the other closures).
 */
export const GENERIC_REBRAND_BOOTSTRAP = `
(() => {
  const cache = new Map();
  const flatProtoFor = (kind) => {
    let fp = cache.get(kind);
    if (fp) return fp;
    fp = Object.create(null);
    const proto = kind === 'Array' ? Array.prototype : Object.prototype;
    for (let p = proto; p; p = Object.getPrototypeOf(p)) {
      for (const n of Object.getOwnPropertyNames(p)) {
        if (n === 'constructor' || n === '__proto__') continue;
        if (Object.prototype.hasOwnProperty.call(fp, n)) continue;
        Object.defineProperty(fp, n, Object.getOwnPropertyDescriptor(p, n));
      }
      for (const s of Object.getOwnPropertySymbols(p)) {
        if (Object.prototype.hasOwnProperty.call(fp, s)) continue;
        Object.defineProperty(fp, s, Object.getOwnPropertyDescriptor(p, s));
      }
    }
    cache.set(kind, fp);
    return fp;
  };
  return (value, kind) => { Object.setPrototypeOf(value, flatProtoFor(kind)); return value; };
})();
`;

/**
 * Guest-side reflection helper as an UNREACHABLE closure (like the id registry +
 * exotic rebrand) — the no-forgery discipline: retained host-side, NEVER exposed
 * on the guest global, so guest code cannot reach it to influence the host's view.
 *
 * Returns a single function `(op, target, key, arg) => result` for the OUT object
 * wrapper's faithful traps (T12). The host can't `Object.getOwnPropertyDescriptor`
 * a guest object directly (no `ctx.getOwnPropertyDescriptor` — QUICKJS_API.md), so
 * descriptors are reconstructed guest-side and read field-by-field by the host:
 *   - `descriptor` → a fresh object `{present, isAccessor, value?, get?, set?,
 *      writable, enumerable, configurable}` (the host marshals `value`/`get`/`set`
 *      OUT through the membrane); `present:false` if `key` is not an own prop.
 *   - `getProto` → the object's [[Prototype]] (a guest object or null) for the
 *      wrapper's `getPrototypeOf` (wrapped OUT → cross-realm proto chain).
 *   - `setProto` → `Reflect.setPrototypeOf(target, key)` for `setPrototypeOf`.
 *   - `has` → `key in target` (walks the guest prototype chain) for `has`.
 *   - `isExtensible` → `Object.isExtensible(target)`.
 *   - `set` → `target[key] = arg` (host→guest write-through); returns whether the
 *      assignment took (false on a frozen/read-only prop, matching Node's loose
 *      `set` trap result), so the host trap returns it.
 *   - `delete` → `delete target[key]`; returns the result.
 *   - `define` → `Object.defineProperty(target, key, arg)` write-through (`arg` is a
 *      guest descriptor the host built — data, or accessor with marshalled guest fns).
 *   - `preventExtensions` → `Object.preventExtensions(target)`.
 * `key` is passed as a guest handle (string OR symbol) so symbol-keyed props work.
 */
export const REFLECT_BOOTSTRAP = `
(() => {
  const gOPD = Object.getOwnPropertyDescriptor;
  return (op, target, key, arg) => {
    switch (op) {
      case 'descriptor': {
        const d = gOPD(target, key);
        if (d === undefined) return { present: false };
        const isAccessor = ('get' in d) || ('set' in d);
        return isAccessor
          ? { present: true, isAccessor: true, get: d.get, set: d.set, enumerable: d.enumerable, configurable: d.configurable }
          : { present: true, isAccessor: false, value: d.value, writable: d.writable, enumerable: d.enumerable, configurable: d.configurable };
      }
      case 'getProto': return Object.getPrototypeOf(target);
      case 'setProto': return Reflect.setPrototypeOf(target, key);
      case 'has': return (key in target);
      case 'isExtensible': return Object.isExtensible(target);
      // Reflect.set / Reflect.deleteProperty return the spec success boolean WITHOUT
      // throwing — false on a frozen/read-only/non-extensible-new prop, matching
      // Node's loose host trap (silent no-op; host then rejects strict writes).
      case 'set': return Reflect.set(target, key, arg);
      case 'delete': return Reflect.deleteProperty(target, key);
      case 'define': { Object.defineProperty(target, key, arg); return true; }
      case 'preventExtensions': { Object.preventExtensions(target); return true; }
      default: throw new TypeError('vm reflect: unknown op ' + op);
    }
  };
})();
`;

/** Own keys of an object, by the intrinsics as they are before any guest code; retained like the rest. */
export const OWN_KEYS_BOOTSTRAP = `
(() => {
  const { keys, getOwnPropertyNames: names, getOwnPropertySymbols: symbols } = Object;
  return (target, kind) => (kind === 'keys' ? keys : kind === 'names' ? names : symbols)(target);
})();
`;
