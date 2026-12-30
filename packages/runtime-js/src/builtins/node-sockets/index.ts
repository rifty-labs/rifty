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
type Records = (of: string, args: readonly unknown[]) => unknown;
export interface NodeSockets extends NetAddresses {
  dgram(child?: { process: object; load(id: string): unknown }): Record<string, unknown>;
  openSockets(): ReadonlySet<object>;
  closeSockets(before?: ReadonlySet<object>): void;
  readonly lookupService: Call;
  readonly reverse: Call;
  readonly resolveRecords: Records;
  readonly promises: {
    readonly lookupService: Call;
    readonly reverse: Call;
    readonly resolveRecords: Records;
  };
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

let shipped: object | undefined;
/** The realm's `node:dgram`. */
export function dgramModule(): Record<string, unknown> {
  const module = nodeSockets().dgram();
  shipped = module;
  return module;
}

/**
 * Reads a same-realm child's `node:dgram`, one per child (B10); `own`: its builtins. A host's own
 * `dgram` is left as it is.
 */
export function childDgram(
  process: object,
  own: (id: string) => unknown,
): () => Record<string, unknown> | undefined {
  let module: Record<string, unknown> | undefined;
  return () => {
    if (loadBuiltin('dgram') !== shipped) return undefined;
    module ??= nodeSockets().dgram({ process, load: (id) => own(`node:${id}`) ?? loadBuiltin(id) });
    return module;
  };
}

/** Closes the UDP sockets opened after this call: a realm goes on to its next program. */
export function captureDatagramSockets(): () => void {
  const before = loaded?.openSockets();
  return () => loaded?.closeSockets(before);
}
