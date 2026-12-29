/**
 * ADR-0673: the owner constructs, serves and ends every no-COI child's Worker; a guest realm
 * constructs none. Chromium drops a nested Worker's termination notice when its parent's realm ends
 * just after, and keeps that parent until reload (ADR-0548). The parent keeps its `ChildProcess` on
 * direct ports and names the child by a token it made: the owner hears it by the parent's host port,
 * and ends it by a sync call, so nothing the child asks after that is served.
 */
import { browserGlobals, ownTarget } from '@riftydev/io/internal/primitives';
import { readKernelSyncApi } from '@riftydev/kernel';
import { getKernelHandlers } from '@riftydev/kernel/internal/rpc';
import { type ReplyFileOffer, offerReplyFile } from './child-reply-file.ts';
import {
  NO_COI_CHILD_NAME,
  answerNoCoiChild,
  callerOf,
  noCoiChildTransport,
  noCoiRouteCaller,
} from './no-coi-child-transport.ts';
import type { NoCoiChildInit } from './no-coi-child-worker.ts';
import { noCoiOwnerUnanswered } from './owner-unanswered.ts';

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

/** The realm's own, taken before a guest's `MessagePort`, whose listener holds the guest's loop. */
const HostChannel = globalThis.MessageChannel;

/** By token: how to end it; `null`: its end overtook its start, which then starts nothing. */
const hosted = new Map<string, (() => void) | null>();

/** By token: the ports a child has open, and the child of the owner's realm it descends from. */
const listening = new Map<string, { readonly root: string; readonly ports: readonly number[] }>();
const portWatches = new Set<() => void>();

function setPorts(token: string, root: string, ports: readonly number[]): void {
  if (ports.length > 0) listening.set(token, { root, ports });
  else if (!listening.delete(token)) return;
  for (const changed of [...portWatches]) changed();
}

/** Ports of the children this realm starts from now on, and of theirs. */
export function noCoiChildPorts(): {
  list(): number[];
  /** `changed`: any child opened or closed one. Returns how to stop. */
  watch(changed: () => void): () => void;
} {
  const before = new Set(hosted.keys());
  return {
    list: () =>
      [...listening.values()].filter(({ root }) => !before.has(root)).flatMap(({ ports }) => ports),
    watch(changed) {
      portWatches.add(changed);
      return () => void portWatches.delete(changed);
    },
  };
}

/** `parent`: the hosted child that asks; its children end with it. */
export function hostNoCoiChild(
  request: NoCoiChildRequest,
  parent?: { readonly root: string; readonly children: Set<string> },
): void {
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
  const caller = noCoiRouteCaller(init.transport.endpoint);
  if (caller === null) {
    refuse("the no-COI child's route is refused");
    return;
  }
  let worker: Worker;
  try {
    worker = new (browserGlobals().Worker)(noCoiChildTransport().workerUrl, {
      type: 'module',
      name: NO_COI_CHILD_NAME,
    });
  } catch (error) {
    refuse(error instanceof Error ? error.message : String(error));
    return;
  }
  const root = parent?.root ?? token;
  const children = new Set<string>();
  const host = new HostChannel();
  let live = true;
  // Once: a program may replace `URL` later.
  const asker = callerOf(init.transport.endpoint);
  const replies = offerReplyFile(
    (question) => answerNoCoiChild(question, asker),
    caller.hold,
    // Nothing it asks after that is answered: it ends, saying why.
    (message) => events.postMessage({ type: 'error', message }),
  );
  // Once: its token leaves `hosted` first.
  const end = (): void => {
    live = false;
    worker.terminate();
    caller.end();
    host.port1.close();
    events.close();
    parent?.children.delete(token);
    for (const child of [...children]) endNoCoiChild(child);
    setPorts(token, root, []);
    replies.end();
  };
  hosted.set(token, end);
  parent?.children.add(token);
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
    const start = (offer: ReplyFileOffer): void => {
      if (!live) return;
      const ports = 'port' in offer ? [offer.port] : [];
      worker.postMessage({ ...init, replies: offer }, [...transfer, host.port2, ...ports]);
    };
    // Not `instanceof Promise`: a program may have put its own there.
    if ('then' in replies.offer) void replies.offer.then(start);
    else start(replies.offer);
  };
  ownTarget(worker).addEventListener('message', ready);
  ownTarget(host.port1).onmessage = (event: MessageEvent) => {
    const [lane, ...transfer] = event.ports;
    const frame = event.data as {
      token?: unknown;
      init?: unknown;
      end?: unknown;
      ports?: unknown;
    } | null;
    if (typeof frame?.end === 'string') {
      endNoCoiChild(frame.end);
      return;
    }
    if (Array.isArray(frame?.ports)) {
      setPorts(token, root, frame.ports);
      return;
    }
    // A start it sent before its end is not delivered: the port is closed.
    if (lane === undefined || typeof frame?.token !== 'string' || !frame.init) {
      for (const port of event.ports) port.close();
      return;
    }
    hostNoCoiChild(
      { token: frame.token, init: frame.init as NoCoiChildInit, transfer, events: lane },
      { root, children },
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
          if (noCoiOwnerUnanswered(error)) continue;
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
