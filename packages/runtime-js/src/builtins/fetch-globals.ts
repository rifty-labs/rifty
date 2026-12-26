/**
 * What a realm installs around Node's fetch, whichever its composition has (ADR-0622): the host's
 * fetch kept at `HOST_FETCH` (rifty's own resource I/O), Node's web streams, the Blob keepalive and
 * the streaming-Wasm ceiling (ADR-0541). The globals themselves are the composition's: Node's
 * (`fetch/install.ts`) or their absence (`fetchAbsent`, `@riftydev/io`).
 */
import {
  HOST_FETCH,
  NotImplementedError,
  bindHostFetch,
  isWorker,
  realmRecord,
  registerBuiltins,
} from '@riftydev/io';
import { runtimeProxy } from '../internal/proxy-identity.ts';
import { installWebStreams } from '../internal/web-stream-transfer.ts';
import { baseBuiltins } from './groups/base.ts';
import { installBlobKeepalive } from './host-async-keepalive.ts';
import streamWeb from './stream-web.ts';

const installed = Symbol.for('rifty.fetch.installed');

export interface FetchTarget {
  fetch?: typeof fetch;
  WebAssembly?: Pick<typeof WebAssembly, 'compileStreaming' | 'instantiateStreaming'>;
}

/** Node's fetch globals on `target` over the host's fetch: Node's, or their absence. */
export type NodeFetch = (target: FetchTarget, hostFetch: typeof fetch) => void;

/** Once per target, before guest entry; the host's fetch is captured before `part` installs. */
export function installFetchGlobals(part: NodeFetch, target: FetchTarget = globalThis): void {
  const slots = target === globalThis ? realmRecord : target;
  if (Object.hasOwn(slots, installed) || typeof target.fetch !== 'function') return;
  const realm = realmRecord as { [HOST_FETCH]?: typeof fetch };
  const nativeFetch =
    target === globalThis
      ? (realm[HOST_FETCH] ?? bindHostFetch(target.fetch.bind(target)))
      : target.fetch.bind(target);
  if (target === globalThis && !Object.hasOwn(realm, HOST_FETCH))
    Object.defineProperty(realm, HOST_FETCH, { value: nativeFetch });
  if (target === globalThis && isWorker()) {
    registerBuiltins([baseBuiltins]);
    // Captures the host's `Response` for rifty's own resource I/O before `part` replaces it.
    installWebStreams(streamWeb);
    installBlobKeepalive(globalThis);
  }
  part(target, nativeFetch);
  Object.defineProperty(slots, installed, { value: true });
}

const WEBASSEMBLY_STREAMING_APIS = ['compileStreaming', 'instantiateStreaming'] as const;

/**
 * Preserve effective property + name/length/own descriptors; close the realm loudly. The source
 * first, as Node awaits it: its rejection is the call's (nothing left unhandled); once it settles,
 * the ceiling's, made at the call (the guest's frames). `await`, not `Promise.resolve`/`then`: no
 * guest replacement reaches it.
 */
export function installWebAssemblyStreamingCeilings(namespace: FetchTarget['WebAssembly']): void {
  if (namespace === undefined) return;

  for (const name of WEBASSEMBLY_STREAMING_APIS) {
    const original = namespace[name];
    if (typeof original !== 'function') continue;
    const feature = `WebAssembly.${name}`;
    const ceiling = runtimeProxy(original, {
      apply(_target, _this, args: unknown[]) {
        return rejectAfter(args[0], new NotImplementedError(feature));
      },
    });
    const descriptor = findPropertyDescriptor(namespace, name);
    Object.defineProperty(namespace, name, {
      configurable: descriptor?.configurable ?? true,
      enumerable: descriptor?.enumerable ?? false,
      value: ceiling,
      writable: descriptor !== undefined && 'writable' in descriptor ? descriptor.writable : true,
    });
  }
}

async function rejectAfter(source: unknown, error: Error): Promise<never> {
  await source;
  throw error;
}

function findPropertyDescriptor(target: object, key: PropertyKey): PropertyDescriptor | undefined {
  let owner: object | null = target;
  while (owner !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(owner, key);
    if (descriptor !== undefined) return descriptor;
    owner = Object.getPrototypeOf(owner) as object | null;
  }
  return undefined;
}
