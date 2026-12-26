import { isReadable, realmRecord } from '@riftydev/io';
import { toWellFormed } from '../../internal/posix-file-url.ts';
import { proxyIdentity } from '../../internal/proxy-identity.ts';
import { publicNodeProcess } from '../process-public.ts';
import type { NodeProcess } from '../process.ts';

const key = Symbol.for('rifty.fetch.platform');

export interface FetchPlatformBindings {
  readonly isProxy: (value: unknown) => boolean;
  readonly prepareBodyAbort: (
    stream: ReadableStream<Uint8Array>,
  ) => ((reason: unknown) => void) | undefined;
  readonly toUSVString: (value: string) => string;
  readonly isUSVString: (value: string) => boolean;
  readonly emitWarning: (message: string, options: { code: string }) => void;
}

/** Node's private predicates, scoped to Fetch; install before guest entry. */
export function installFetchPlatformBindings(): FetchPlatformBindings {
  const realm = realmRecord as Record<symbol, FetchPlatformBindings | undefined>;
  const existing = realm[key];
  if (existing !== undefined) return existing;
  const identity = proxyIdentity();
  const bindings: FetchPlatformBindings = Object.freeze({
    isProxy: identity.isProxy,
    prepareBodyAbort(stream: ReadableStream<Uint8Array>) {
      if (!isReadable(stream)) return undefined;
      return (reason: unknown): void => {
        void stream.cancel(reason).catch((error: unknown) => {
          if ((error as { code?: unknown }).code !== 'ERR_INVALID_STATE') throw error;
        });
      };
    },
    toUSVString: toWellFormed,
    isUSVString: (value: string) => toWellFormed(value) === value,
    emitWarning: (message: string, options: { code: string }) =>
      (publicNodeProcess() as NodeProcess).emitWarning(message, options),
  });

  Object.defineProperty(realm, key, { value: bindings });
  return bindings;
}
