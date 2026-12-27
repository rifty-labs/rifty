/**
 * The realm's web classes for rifty's own HTTP: Node's, taken once its fetch is in, whatever the
 * program (vitest's happy-dom) puts on the global later. `host-fetch.ts` keeps the browser's, taken
 * before. A realm without Node's fetch has nothing to take: there the global is read at each use, a
 * stand-in or what the program put in its place.
 */
import { realmRecord } from '../realm-record.ts';

const CLASSES = Symbol.for('rifty.io.realm-web-classes.v1');

type Classes = Pick<typeof globalThis, 'AbortController' | 'Headers' | 'Request' | 'Response'>;
type Class = Record<PropertyKey, unknown> & (new (...args: unknown[]) => object);

/** Constructible, and its `prototype` is writable: the proxy may answer with another. */
function RealmClass() {}

function realmClass<K extends keyof Classes>(name: K): Classes[K] {
  const current = () =>
    ((realmRecord[CLASSES] as Classes | undefined) ?? globalThis)[name] as unknown as Class;
  return new Proxy(RealmClass as unknown as Classes[K], {
    construct: (_, args) => new (current())(...args),
    get: (_, key) => current()[key],
  });
}

export type AbortController = globalThis.AbortController;
export type Headers = globalThis.Headers;
export type Request = globalThis.Request;
export type Response = globalThis.Response;
export const AbortController = /* @__PURE__ */ realmClass('AbortController');
export const Headers = /* @__PURE__ */ realmClass('Headers');
export const Request = /* @__PURE__ */ realmClass('Request');
export const Response = /* @__PURE__ */ realmClass('Response');

/** Once per realm, with Node's fetch classes on the global and no program yet. */
export function captureRealmWebClasses(): void {
  const { AbortController, Headers, Request, Response } = globalThis;
  realmRecord[CLASSES] ??= { AbortController, Headers, Request, Response };
}
