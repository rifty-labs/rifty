/** `net`'s address classes, `node:dgram` and `dns`' service names: `sockets.ts` and Node's own files, one file their first use reads (ADR-0640). */
import {
  Buffer,
  type NetAddresses,
  NotImplementedError,
  loadBuiltin,
  markTransferMode,
  nodeEventsShared,
  nodeInternals,
  primordials,
} from '@riftydev/io';
import { bindFrame, isIP } from '@riftydev/io/internal';
import { markAsUncloneable } from '../../internal/clone-marks.ts';
import { readByLoop } from '../../internal/event-loop-keepalive.ts';
import { nodeError } from '../../internal/node-validators.ts';
import { URLConstructor } from '../../internal/posix-file-url.ts';
import { holdHostIo } from '../host-async-hold.ts';
import { askPool } from '../pool-request.ts';
import { sameRealmCallbacks } from '../process-bootstrap-identity.ts';
import { publicNodeProcess } from '../process-public.ts';
import { pollCallbackQueue } from '../timers-poll.ts';
import { setImmediate } from '../timers.ts';
import { deprecate, inspect, promisify } from '../util.ts';
import { nodeSocketsOver } from './from-file.ts';

type Call = (...args: unknown[]) => unknown;
type Asked = 'callback' | 'promise';
export interface Resolvers {
  /** `dns.Resolver` and `dns.promises.Resolver`. */
  readonly classes: Readonly<Record<Asked, object>>;
  /** A function of `dns`, by the servers of `program`. */
  ask(program: object, kind: Asked, name: string, args: readonly unknown[]): unknown;
  setServers(program: object, kind: Asked, servers: unknown): void;
}
export interface NodeSockets extends NetAddresses {
  dgram(): Record<string, unknown>;
  openSockets(): ReadonlySet<object>;
  closeSockets(before?: ReadonlySet<object>): void;
  readonly lookupService: Call;
  readonly promises: { readonly lookupService: Call };
  readonly resolvers: Resolvers;
}

let loaded: NodeSockets | undefined;
export function nodeSockets(): NodeSockets {
  // What the file takes from the bundle: `HOST` of the generator names each one's module.
  loaded ??= nodeSocketsOver({
    Buffer,
    NotImplementedError,
    askPool,
    bindFrame,
    deprecate,
    holdHostIo,
    inspect,
    isIP,
    loadBuiltin,
    markAsUncloneable,
    markTransferMode,
    nodeError,
    nodeEventsShared,
    nodeInternals,
    pollCallbackQueue,
    primordials,
    promisify,
    publicNodeProcess,
    readByLoop,
    sameRealmCallbacks,
    setImmediate,
    URLConstructor,
  }) as NodeSockets;
  return loaded;
}

/** Closes the UDP sockets opened after this call: a realm goes on to its next program. */
export function captureDatagramSockets(): () => void {
  const before = loaded?.openSockets();
  return () => loaded?.closeSockets(before);
}
