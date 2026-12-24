import { openHostBroadcastChannel } from '@riftydev/io';
import { type PortRegistrationOwner, bridgeHold, connectionClosed, holdLoop } from '../registry.ts';
import { onRealmDeath } from './realm-life.ts';

/**
 * Answers every message of `channel` until the returned teardown, idempotent. A port can be given
 * up while a request is answered (`server.close()` in a handler, inside `answer` itself): the
 * channel, and the process, stay until that answer is out. `answer` returns undefined for a
 * message it ignores; it can end after its answer is out, which it says by `out`. `owner`: whose
 * process it holds.
 */
export function answerUntilDrained(
  channel: BroadcastChannel,
  answer: (data: unknown, out: () => void) => Promise<void> | undefined,
  owner: () => PortRegistrationOwner | undefined,
): () => void {
  let torn = false;
  let answering = 0;
  const onMessage = async (event: MessageEvent): Promise<void> => {
    if (torn) return;
    const release = holdLoop(owner());
    answering++;
    try {
      await answer(event.data, release);
    } finally {
      release();
      if (--answering === 0 && torn) channel.close();
    }
  };
  channel.addEventListener('message', onMessage);
  return () => {
    if (torn) return;
    torn = true;
    channel.removeEventListener('message', onMessage);
    if (answering === 0) channel.close();
  };
}

/** One request of a client in another realm, as its answer sees it. */
export interface Client {
  /** Aborts once the client left: its `cancel` frame, or the death of its realm. */
  readonly signal: AbortSignal;
  /** The program's answer to `request`. */
  run(dispatch: (request: Request) => Promise<Response>, request: Request): Promise<Response>;
}

/**
 * Runs `answer` for one request and hears its client until the request's connection closed; the
 * process is held by the answer (`out`) and by the connection itself (ADR-0644). An answer not read
 * to its end (the client left, the bridge refused it) is cancelled.
 */
export async function answerClient(
  channel: BroadcastChannel,
  request: { readonly requestId: string; readonly realm?: string },
  answer: (exchange: Client) => Promise<void>,
  out: () => void,
): Promise<void> {
  const client = new AbortController();
  const over = new AbortController();
  let response: Response | undefined;
  let closed: Promise<void> | undefined;
  const exchange: Client = {
    signal: client.signal,
    async run(dispatch, asked) {
      bridgeHold.set(asked, out);
      try {
        response = await dispatch(asked);
        return response;
      } finally {
        closed = connectionClosed.get(asked);
      }
    },
  };
  const left = (): void => client.abort();
  const onMessage = ({ data }: MessageEvent): void => {
    if (data.type === 'cancel' && data.requestId === request.requestId) left();
  };
  // Its own listener: a client may leave after the port was given up.
  channel.addEventListener('message', onMessage);
  if (request.realm !== undefined) onRealmDeath(request.realm, over.signal, left);
  try {
    await answer(exchange);
  } finally {
    // Rejects for a body that failed: it has ended.
    await response?.body?.cancel().catch(() => {});
    out();
    await closed;
    over.abort();
    channel.removeEventListener('message', onMessage);
  }
}

/**
 * Client side, after an answer: its connection may still be open, a head can go out alone and an
 * upload be unread, and ends with the client's socket.
 */
export function cancelLate(
  socket: AbortSignal | undefined,
  channelName: string,
  requestId: string,
): void {
  const cancel = (): void => {
    const channel = openHostBroadcastChannel(channelName);
    channel.postMessage({ type: 'cancel', requestId });
    channel.close();
  };
  socket?.addEventListener('abort', cancel, { once: true });
}
