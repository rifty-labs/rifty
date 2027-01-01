/**
 * The names of the project's Unix-domain sockets (ADR-0660). One is an entry of the project's file
 * system, so a second bind, a stale file, `rename` and another project's same path need nothing here.
 * The bytes: `pipe.ts`.
 */
import {
  Buffer,
  NotImplementedError,
  deferTask,
  openHostBroadcastChannel,
  ownTarget,
  registerSocketEnd,
  socketFiles,
} from '@riftydev/io';
import { asyncContext, endTakes } from '@riftydev/io/internal';
import { AbortController } from '@riftydev/io/internal/web-classes';
import { postOnce } from './cross-realm/loopback.ts';
import {
  REALM,
  REALM_LOCKS,
  holdRealm,
  onRealmDeath,
  realmIsHeld,
} from './cross-realm/realm-life.ts';
import type { PipeKnock } from './pipe.ts';
import type { AcceptConnection } from './port-registrations.ts';
import { holdLoop } from './registry.ts';

/** `sun_path`. */
const PATH_BYTES = 108;

/** Over the channel of a realm that listens. */
interface Knock {
  readonly to: string;
  readonly connection: string;
  readonly realm: string;
}

const ERRORS: Record<string, readonly [errno: number, text: string]> = {
  EACCES: [-13, 'permission denied'],
  EADDRINUSE: [-98, 'address already in use'],
  ECONNREFUSED: [-111, 'connection refused'],
  EINVAL: [-22, 'invalid argument'],
  ELOOP: [-40, 'too many symbolic links encountered'],
  ENOENT: [-2, 'no such file or directory'],
  ENOTDIR: [-20, 'not a directory'],
};

const connectError = (code: string, address: string): Error =>
  Object.assign(new Error(`connect ${code} ${address}`), {
    errno: ERRORS[code]?.[0],
    code,
    syscall: 'connect',
    address,
  });

/** `uvExceptionWithHostPort`: a pipe's port is -1. */
const listenError = (code: string, address: string): Error =>
  Object.assign(new Error(`listen ${code}: ${ERRORS[code]?.[1] ?? code} ${address}`), {
    code,
    errno: ERRORS[code]?.[0],
    syscall: 'listen',
    address,
    port: -1,
  });

const knocksName = (realm: string): string => `rifty:sockets:${realm}`;

function files(feature: string) {
  if (!socketFiles || typeof BroadcastChannel === 'undefined' || !REALM_LOCKS)
    throw new NotImplementedError(
      feature,
      'a path socket needs the runtime file system, BroadcastChannel and Web Locks',
    );
  registerSocketEnd(closePaths);
  return socketFiles;
}

function checkPath(feature: string, path: string): boolean {
  if (path.startsWith('\0'))
    throw new NotImplementedError(`${feature}.abstract`, 'no abstract sockets; listen on a file');
  return !path.includes('\0') && Buffer.byteLength(path) <= PATH_BYTES;
}

export interface PathPeer {
  /** `<realm>.<n>` of the socket bound there. */
  readonly id?: string;
  readonly error: Error;
}

/** Whom `net.connect(path)` reaches; `error` is that of a connection nobody takes. */
export function peerAt(path: string): PathPeer {
  const names = files('net.connect.path');
  let code = 'EINVAL';
  let id: string | undefined;
  try {
    if (checkPath('net.connect.path', path)) {
      code = 'ECONNREFUSED';
      id = names.at(path);
    }
  } catch (error) {
    if (error instanceof NotImplementedError) throw error;
    code = (error as { code: string }).code;
  }
  return { id, error: connectError(code, path) };
}

/** A client's word to the realm that bound `id`. */
export function knockAtPath(
  { id = '', error }: PathPeer,
  connection: string,
  lost: () => void,
): PipeKnock {
  const [realm = ''] = id.split('.');
  const answered = new AbortController();
  return {
    send(): void {
      const say = (): void => {
        const knocks = openHostBroadcastChannel(knocksName(realm));
        knocks.postMessage({ to: id, connection, realm: REALM } satisfies Knock);
        knocks.close();
      };
      onRealmDeath(realm, answered.signal, lost);
      // The program may end now.
      if (realmIsHeld) say();
      else void holdRealm().then(say);
    },
    unseen: () => {},
    again: () => {},
    refused: error,
    stop: () => answered.abort(),
  };
}

interface Listener {
  readonly onConnection: AcceptConnection;
  readonly release: () => void;
  /** Its `listen()`'s. */
  readonly frame: object | null;
}

/** This realm's bound sockets. */
const listeners = new Map<string, Listener>();
let bound = 0;
let knocks: BroadcastChannel | undefined;

function answerKnocks(): void {
  if (knocks) return;
  // Stays for the realm's life: a closed server's entry may still be found under another name.
  knocks = openHostBroadcastChannel(knocksName(REALM));
  const answer = async ({ to, connection, realm }: Knock): Promise<void> => {
    if (!(await listeners.get(to)?.onConnection(connection, realm)))
      postOnce(connection, { refuse: true });
  };
  // Held first: the peer waits for this realm's lock from its answer on.
  ownTarget(knocks).onmessage = ({ data }: MessageEvent<Knock>) =>
    void holdRealm().then(() => deferTask(() => void answer(data)));
}

/** Binds `path`; the returned call closes it. Throws Node's listen error. */
export function listenPath(
  path: string,
  access: { readable: boolean; writable: boolean },
  onConnection: Listener['onConnection'],
  holding: () => boolean,
): () => void {
  const names = files('net.Server.listen.path');
  if (!checkPath('net.Server.listen.path', path)) throw listenError('EINVAL', path);
  const id = `${REALM}.${++bound}`;
  // Who finds the entry waits for this lock; a host has it by now (`realmHeld`).
  void holdRealm();
  answerKnocks();
  let entry: string;
  try {
    entry = names.bind(path, id, access);
  } catch (error) {
    const { code } = error as { code: string };
    // libuv's: a missing directory is no permission.
    throw listenError(code === 'EEXIST' ? 'EADDRINUSE' : code === 'ENOENT' ? 'EACCES' : code, path);
  }
  const release = holdLoop(holding, 'PipeWrap');
  listeners.set(id, { onConnection, release, frame: asyncContext.c });
  return () => {
    release();
    listeners.delete(id);
    names.unlink(entry);
  };
}

/** The program ended: its descriptors close, its peers hear it. */
function closePaths(): void {
  for (const [id, { release, frame }] of listeners) {
    if (!endTakes(frame)) continue;
    release();
    listeners.delete(id);
  }
}
