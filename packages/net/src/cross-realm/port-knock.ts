/** The way to another realm's port: a client's first frames, sent again only where nobody heard them. */
import { hasPortTable, openHostBroadcastChannel, portProject } from '@riftydev/io';
import { clearTimeout, setTimeout } from '@riftydev/io/internal/timers';
import type { PipeFrame } from '../pipe.ts';
import type { ConnectionEnds } from '../port-registrations.ts';
import { channelNameFor } from '../ws/channel.ts';
import { LAST_FRAMES_MS, REALM } from './realm-life.ts';

export type HeaderPairs = readonly (readonly [string, string])[];

export interface OpenFrame {
  readonly requestId: string;
  readonly realm: string;
  readonly url: string;
  readonly method: string;
  /** As `PortRequest`'s; with it the client takes a `head` of `1xx` too. */
  readonly target?: string | undefined;
  readonly headers: HeaderPairs;
  /** The request has a body: it follows on the exchange's channel. */
  readonly body: boolean;
  readonly sent: number;
}

/** Asks to be let in with bytes (ADR-0707): the owner accepts, or tells that it answers requests. */
export interface ConnectFrame {
  readonly connection: string;
  readonly realm: string;
  readonly from: ConnectionEnds;
  /** `PassedFrame`s follow. */
  readonly early: boolean;
  /** Whom it connected to (`portBind`): another `listen` there does not hear it. */
  readonly bind: number;
  readonly sent: number;
}

/** From a client that its server did not answer yet. */
export interface PassedFrame {
  readonly to: string;
  readonly frame: PipeFrame;
}

export type PortFrame = OpenFrame | ProbeFrame | ConnectFrame | PassedFrame;

/** Asks the port's owner of an exchange without an answer yet: `unseen` where it took the port over. */
export interface ProbeFrame {
  readonly probe: string;
  readonly realm: string;
  /** Which of its realm's first frames the last one of this exchange was: they are heard in turn. */
  readonly sent: number;
}

/**
 * A port's channel. A project with a table of ports has its own: Workbench and an SDK sandbox on one origin
 * may serve one port, each for its own preview. `table`: whether the server's realm shares this one's.
 */
export const portName = (port: number, table = hasPortTable()): string => {
  const project = table ? portProject() : undefined;
  return channelNameFor(
    `ws://loopback-port.local:${port}/__rifty_loopback${project === undefined ? '' : `/${project}`}`,
  );
};

export type FrameChannel = Pick<
  BroadcastChannel,
  'postMessage' | 'close' | 'addEventListener' | 'removeEventListener'
> & {
  /** What had come to the channel by now is heard. A native one has no queue of its own before the page's. */
  readonly settled?: () => Promise<void>;
};
/** Channels of the exchanges, and of a client at a port: a page's by its ear (`page-ear.ts`), there before the first one. */
export let openFrames: (name: string) => FrameChannel = openHostBroadcastChannel;
export const openFramesBy = (open: typeof openFrames): void => {
  openFrames = open;
};

/** First frames this realm sent, to any port. */
let sends = 0;
const clients = new Map<string, { readonly channel: FrameChannel; requests: number }>();

/**
 * A port's channel, one for all requests of this realm it has not accepted yet: each hears the
 * others', so one per request costs their square (500 modules of a page: twice the time).
 */
function portClient(
  port: number,
  table: boolean,
): {
  post(frame: PortFrame): void;
  close(): void;
} {
  const name = portName(port, table);
  const shared = clients.get(name) ?? {
    channel: openFrames(name),
    requests: 0,
  };
  clients.set(name, shared);
  shared.requests++;
  let open = true;
  return {
    post: (frame) => shared.channel.postMessage(frame),
    close: () => {
      if (!open) return;
      open = false;
      if (--shared.requests > 0) return;
      clients.delete(name);
      shared.channel.close();
    },
  };
}

/**
 * A client's first frame to the server of a port, which `holds` it: said again only where that one tells
 * that it never heard it (ADR-0671), and `letGo` once the port is another's. It asks when told to.
 */
export function knockAtPort(
  port: number,
  id: string,
  frame: Omit<OpenFrame, 'sent'> | Omit<ConnectFrame, 'sent'>,
  holds: () => boolean | Promise<boolean>,
  letGo: () => void,
  table = hasPortTable(),
) {
  const channel = portClient(port, table);
  let open = true;
  let sent = 0;
  let waits: ReturnType<typeof setTimeout> | undefined;
  const early: PassedFrame[] = [];
  const send = (): void => {
    if (!open) return;
    sent = ++sends;
    channel.post({ ...frame, sent } as OpenFrame | ConnectFrame);
    for (const each of early) channel.post(each);
  };
  return {
    send,
    /** Behind the first one, each time that is sent. */
    also(next: PassedFrame): void {
      early.push(next);
      channel.post(next);
    },
    /** `false`: the port is another's by now. */
    async ask(): Promise<boolean> {
      const held = await holds();
      if (waits !== undefined) return true;
      if (!held) letGo();
      else if (open && sent > 0) channel.post({ probe: id, realm: REALM, sent });
      return held;
    },
    async unseen(of: number): Promise<void> {
      // It had heard this one, or that is to an earlier one.
      if (!open || waits !== undefined || of !== sent) return;
      // Its run has the port from `listen` on, but never heard it.
      if (!table || !(await holds())) letGo();
      else send();
    },
    /** Who has the port now heard it before it had it: the last one may have let it in. */
    again(wanted = () => true): void {
      clearTimeout(waits);
      // For the delivery of an `accept` alone: it was sent before the port was let go.
      waits = setTimeout(() => {
        waits = undefined;
        if (open && wanted()) send();
      }, LAST_FRAMES_MS);
    },
    stop(): void {
      open = false;
      clearTimeout(waits);
      channel.close();
    },
  };
}
