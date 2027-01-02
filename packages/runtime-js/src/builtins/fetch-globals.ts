/**
 * What a realm installs around Node's fetch, whichever its composition has (ADR-0622): the host's
 * fetch kept at `HOST_FETCH` and its stream classes (rifty's own resource I/O), the composition's
 * web streams and the Blob keepalive. The globals
 * themselves are the composition's: Node's (`fetch/install.ts`, `groups/web-streams.ts`) or their
 * absence (`fetchAbsent`, `webStreamsAbsent`, `@riftydev/io`).
 */
import {
  type BuiltinGroup,
  HOST_FETCH,
  bindHostFetch,
  captureHostStreams,
  isWorker,
  realmRecord,
  registerBuiltins,
  webStreams,
} from '@riftydev/io';
import { baseBuiltins } from './groups/base.ts';
import { installBlobKeepalive } from './host-async-keepalive.ts';
import type { StreamingNamespace } from './wasm-streaming.ts';

const installed = Symbol.for('rifty.fetch.installed');

export interface FetchTarget {
  fetch?: typeof fetch;
  WebAssembly?: StreamingNamespace;
}

/**
 * Node's fetch globals on `target` over the host's fetch: Node's, or their absence. `webStreams`: the
 * web streams its bodies take, composed where the realm's list names neither them nor their absence
 * (as base carried them before they were a group). `absent`: their absence (`fetchAbsent`), as a
 * composition's check reads it (ADR-0622).
 */
export type NodeFetch = ((target: FetchTarget, hostFetch: typeof fetch) => void) & {
  readonly webStreams?: BuiltinGroup;
  readonly absent?: true;
};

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
    if (webStreams === undefined && part.webStreams) registerBuiltins([part.webStreams]);
    // The host's `Response`, `Blob` and stream classes for rifty's own resource I/O, before the
    // realm's replace them.
    captureHostStreams();
    if (webStreams === undefined)
      throw new TypeError(
        "This realm's builtin list names neither webStreamsBuiltins (@riftydev/runtime-js/internal/builtins/web-streams) nor webStreamsAbsent (@riftydev/io): capability 'web-streams'",
      );
    webStreams.install();
    installBlobKeepalive(globalThis);
  }
  part(target, nativeFetch);
  Object.defineProperty(slots, installed, { value: true });
}
