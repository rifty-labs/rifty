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
  dgram(): Record<string, unknown>;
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

/** The realm's `node:dgram`, and its exports as they were made: a program changes the module's. */
let shipped: { module: object; exports: Record<string, unknown> } | undefined;
export function dgramModule(): Record<string, unknown> {
  const module = nodeSockets().dgram();
  shipped = { module, exports: { ...module } };
  return module;
}

/**
 * A same-realm child's `node:dgram`: its `createSocket` runs as the child (`enter`), so a socket made
 * after an await holds that child and goes with it, not with the parent (B10). Node's own body in
 * Node's frame: a wrapper's would push one of the program's out of an error's stack. A host's own
 * `dgram` is left as it is.
 */
export function childDgram(enter: () => () => void): Record<string, unknown> | undefined {
  if (loadBuiltin('dgram') !== shipped?.module) return undefined;
  const { exports } = shipped;
  const Socket = exports.Socket as new (...args: unknown[]) => object;
  return {
    ...exports,
    // biome-ignore lint/complexity/useArrowFunction: Node's `createSocket` takes `new` too.
    createSocket: function (type: unknown, listener: unknown) {
      const leave = enter();
      try {
        return new Socket(type, listener);
      } finally {
        leave();
      }
    },
  };
}

/** Closes the UDP sockets opened after this call: a realm goes on to its next program. */
export function captureDatagramSockets(): () => void {
  const before = loaded?.openSockets();
  return () => loaded?.closeSockets(before);
}
