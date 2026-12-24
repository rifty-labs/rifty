/**
 * ADR-0673: the owner constructs, serves and ends every no-COI child's Worker; a guest realm
 * constructs none. Chromium drops a nested Worker's termination notice when its parent's realm ends
 * just after, and keeps that parent until reload (ADR-0548). The parent keeps its `ChildProcess` on
 * direct ports and names the child by a token it made: the owner hears it by the parent's host port,
 * and ends it by a sync call, so nothing the child asks after that is served.
 */
import { readKernelSyncApi } from '@riftydev/kernel';
import { getKernelHandlers } from '@riftydev/kernel/internal/rpc';
import {
  NO_COI_CHILD_NAME,
  aliasNoCoiCaller,
  dropNoCoiCaller,
  noCoiChildTransport,
} from './no-coi-child-transport.ts';
import type { NoCoiChildInit } from './no-coi-child-worker.ts';

/** `events`: the owner's lane to the parent (a Worker error); `transfer`: the child's own ports. */
export interface NoCoiChildRequest {
  readonly token: string;
  readonly init: NoCoiChildInit;
  readonly transfer: readonly MessagePort[];
  readonly events: MessagePort;
}

export interface NoCoiChildHost {
  start(request: NoCoiChildRequest): void;
  /** Returns once its Worker, and every Worker it started, is ended and refused. */
  end(token: string): void;
}

const END_RPC = 'no-coi-child.end';

/** By token: how to end it; `null`: its end overtook its start, which then starts nothing. */
const hosted = new Map<string, (() => void) | null>();

/** `siblings`: the tokens its parent started, which end with that parent. */
export function hostNoCoiChild(request: NoCoiChildRequest, siblings?: Set<string>): void {
  const { token, init, transfer, events } = request;
  const refuse = (message: string | null): void => {
    if (message !== null) events.postMessage({ type: 'error', message });
    events.close();
    for (const port of transfer) port.close();
  };
  if (hosted.has(token)) {
    const overtaken = hosted.get(token) === null;
    if (overtaken) hosted.delete(token);
    refuse(overtaken ? null : 'no-COI child token is taken');
    return;
  }
  const endpoint = aliasNoCoiCaller(init.transport.endpoint, token);
  if (endpoint === null) {
    refuse("the no-COI child's route is refused");
    return;
  }
  let worker: Worker;
  try {
    worker = new Worker(noCoiChildTransport().workerUrl, {
      type: 'module',
      name: NO_COI_CHILD_NAME,
    });
  } catch (error) {
    dropNoCoiCaller(token);
    refuse(error instanceof Error ? error.message : String(error));
    return;
  }
  const children = new Set<string>();
  const host = new MessageChannel();
  let live = true;
  // Once: its token leaves `hosted` first.
  const end = (): void => {
    live = false;
    worker.terminate();
    dropNoCoiCaller(token);
    host.port1.close();
    events.close();
    siblings?.delete(token);
    for (const child of [...children]) endNoCoiChild(child);
  };
  hosted.set(token, end);
  siblings?.add(token);
  worker.addEventListener('error', (event) => {
    event.preventDefault();
    // After its end the lane is closed: nothing more reaches the parent.
    const message = event.message || 'no-COI child Worker failed during startup or execution';
    events.postMessage({ type: 'error', message });
  });
  // The child says it listens; a later message on this channel is its guest's.
  const ready = (event: MessageEvent): void => {
    if (event.data?.type !== 'no-coi-child-ready' || !live) return;
    worker.removeEventListener('message', ready);
    worker.postMessage(
      { ...init, transport: { ...init.transport, endpoint } } satisfies NoCoiChildInit,
      [...transfer, host.port2],
    );
  };
  worker.addEventListener('message', ready);
  host.port1.onmessage = (event: MessageEvent) => {
    const [lane, ...ports] = event.ports;
    const frame = event.data as { token?: unknown; init?: unknown; end?: unknown } | null;
    if (typeof frame?.end === 'string') {
      endNoCoiChild(frame.end);
      return;
    }
    // A start it sent before its end is not delivered: the port is closed.
    if (lane === undefined || typeof frame?.token !== 'string' || !frame.init) {
      for (const port of event.ports) port.close();
      return;
    }
    hostNoCoiChild(
      { token: frame.token, init: frame.init as NoCoiChildInit, transfer: ports, events: lane },
      children,
    );
  };
}

/** A token it never started, or ended already: nothing else ends. */
export function endNoCoiChild(token: string): void {
  const end = hosted.get(token);
  if (end === undefined) hosted.set(token, null);
  else if (end !== null) {
    hosted.delete(token);
    end();
  }
}

let served = false;
const owner: NoCoiChildHost = {
  start(request) {
    // Before any child exists: a nested parent's end can come before the start it ends.
    if (!served) {
      served = true;
      getKernelHandlers().register(END_RPC, (token) => {
        if (typeof token !== 'string') throw new TypeError(`${END_RPC} takes a token`);
        endNoCoiChild(token);
        return null;
      });
    }
    hostNoCoiChild(request);
  },
  end: endNoCoiChild,
};

let parent: NoCoiChildHost | null = null;

/** A child realm: its children are asked of the owner by this port, from its init. */
export function setNoCoiChildHostPort(port: MessagePort): void {
  parent = {
    start: ({ token, init, transfer, events }) =>
      port.postMessage({ token, init }, [events, ...transfer]),
    // A blocked owner or page (the SW's 504): asked again, so no 'exit' comes before the child's end.
    // Owner unreachable (no Service Worker, page gone): it ends the child when it reads the port.
    end(token) {
      for (;;) {
        try {
          const api = readKernelSyncApi();
          if (api === null) throw new Error(`${END_RPC}: no sync API`);
          api.call(END_RPC, token);
          return;
        } catch (error) {
          if ((error as { status?: unknown } | null)?.status === 504) continue;
          port.postMessage({ end: token });
          return;
        }
      }
    },
  };
}

/** The owner's realm hosts its own children. */
export function noCoiChildHost(): NoCoiChildHost {
  return parent ?? owner;
}
