/** What `pipe.ts`, which imports nothing, is given of this realm. */
import {
  Buffer,
  deferPending,
  deferTask,
  hasPortTable,
  openHostBroadcastChannel,
  ownTarget,
  registerSocketEnd,
  unpooledCopy,
} from '@riftydev/io';
import {
  bindFrame,
  clearInterval,
  runInFrame,
  setInterval,
  setTimeout,
} from '@riftydev/io/internal';
import { AbortController } from '@riftydev/io/internal/web-classes';
import { exchangeName } from './cross-realm/loopback.ts';
import { knockAtPort } from './cross-realm/port-knock.ts';
import {
  LAST_FRAMES_MS,
  REALM,
  holdRealm,
  onRealmDeath,
  portHolder,
  realmIsHeld,
} from './cross-realm/realm-life.ts';
import { handleCompletion, peerEOF } from './http/client-socket.ts';
import { CROSS_REALM_PROBE_MS } from './http/exchange.ts';
import type { PipeKnock, PipeTools } from './pipe.ts';
import {
  type ConnectionEnds,
  type PortRegistration,
  endOf,
  localServer,
} from './port-registrations.ts';
import { holdLoop } from './registry.ts';

/** The fields in Node's order: a `listen` error alone has `code` first. */
export function systemError(syscall: string, code: string, errno: number): Error {
  return Object.assign(new Error(`${syscall} ${code}`), { errno, code, syscall });
}

// Read now: a program's fake timers replace it.
const clock = performance.now.bind(performance);
const { timeOrigin } = performance;
let last = 0;
/** One clock for the realms of a project, to its step (0.1 ms at most); in one realm no two are equal. */
function order(): number {
  last = Math.max(last + 0.001, timeOrigin + clock());
  return last;
}

export const PIPE_TOOLS: PipeTools = {
  realm: REALM,
  AbortController,
  open: (connection) => ownTarget(openHostBroadcastChannel(exchangeName(connection))),
  onRealmDeath,
  onProgramEnd: (end, frame) => registerSocketEnd(end, endOf(frame)),
  holdLoop,
  inFrame: runInFrame as PipeTools['inFrame'],
  bindFrame,
  turn: deferTask,
  pending: deferPending,
  completion: handleCompletion,
  systemError,
  order,
  copy: unpooledCopy,
  buffer: (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length),
  peerEOF,
};

let opened = 0;
export const connectionName = (): string => `${REALM}.${++opened}`;

/**
 * A client's word to who has `port`: `server` of this realm, or `holder` (`portHolder`) of another.
 * `reset`: that one is gone before it let the client in.
 * `early`: the table of ports tells that one reads bytes, and the client is connected.
 */
export function knockForBytes(
  { port, server, holder }: { port: number; server?: PortRegistration; holder: number },
  connection: string,
  from: ConnectionEnds,
  early: boolean,
  reset: Error,
  lost: () => void,
): PipeKnock {
  const knock = knockAtPort(
    port,
    connection,
    // Who had it as the client connected: another `listen` since does not hear it.
    { connection, realm: REALM, from, early, bind: hasPortTable() ? holder : 0 },
    async () =>
      server ? localServer(port) === server : (await portHolder(port, hasPortTable())) === holder,
    () => void setTimeout(lost, LAST_FRAMES_MS),
  );
  const timer = setInterval(() => void knock.ask(), CROSS_REALM_PROBE_MS);
  timer.unref?.();
  return {
    // Whoever hears it waits for this realm's lock. At once where it is held: the program may end now.
    send(): void {
      if (realmIsHeld) knock.send();
      else void holdRealm().then(knock.send);
    },
    pass: early ? (frame) => knock.also({ to: connection, frame }) : undefined,
    unseen: (sent) => void knock.unseen(sent),
    again: () => knock.again(),
    refused: reset,
    stop(): void {
      clearInterval(timer);
      knock.stop();
    },
  };
}
