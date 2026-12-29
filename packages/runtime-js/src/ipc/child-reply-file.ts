/**
 * ADR-0737. A no-COI child waits for its owner's answer in a private file, not in a synchronous
 * request through the Service Worker: the question goes by a port, the answer comes by the file.
 *
 *   0..4 number of the question | 4..8 length | 8..12 hash of the number, the length and the answer | the answer
 *
 * The head is written last. `readwrite-unsafe` promises no order between two handles, so a reader
 * takes an answer only whole: of its own number and with its hash. A head of `ENDED`: the child is.
 */
import { browserGlobals, ownTarget, realmRecord } from '@riftydev/io/internal/primitives';

/** Before a guest's: these are rifty's, and a child asks through nothing else a program can replace. */
const HostChannel = globalThis.MessageChannel;
const now = performance.now.bind(performance);
const { wait } = Atomics;
const { imul, min } = Math;
const { Uint8Array, Uint32Array } = globalThis;

const DIRECTORY = '.rifty-child-replies';
/** `<realm>.<child>`; another name in there is not ours. */
const NAME = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.\d+$/;
/** Longer than a browser keeps a page for the back button. */
const STALE_MS = 60 * 60_000;
const HEAD = 12;
/**
 * A living child's file is never shorter: with no room left on the disk the usual answer still fits.
 * Taken at its start: refused then, the way is the Service Worker's.
 */
const KEPT_BYTES = 64 * 1024;
const GREETING = new TextEncoder().encode('rifty child replies/1');
const MODE = 'readwrite-unsafe';

/** In place of an answer, none of which is empty: the owner holds it. */
const HELD = new Uint8Array(0);

/** All an ended child's file has. A Worker that still waits would run 2 s after `terminate()`. */
const ENDED = Uint32Array.of(0, 1, 0);

type Handle = FileSystemSyncAccessHandle & { readonly mode?: string };
const openHandle = (file: FileSystemFileHandle): Promise<Handle> =>
  (file.createSyncAccessHandle as (o: { mode: string }) => Promise<Handle>).call(file, {
    mode: MODE,
  });

function hashOf(number: number, bytes: Uint8Array): number {
  let hash = imul(0x811c9dc5 ^ number, 0x01000193) ^ bytes.length;
  const words = bytes.byteOffset % 4 === 0 ? bytes.length >> 2 : 0;
  const view = new Uint32Array(bytes.buffer, words ? bytes.byteOffset : 0, words);
  for (let i = 0; i < words; i += 1)
    hash = imul(((hash << 5) | (hash >>> 27)) ^ (view[i] as number), 0x01000193);
  for (let i = words * 4; i < bytes.length; i += 1)
    hash = imul(((hash << 5) | (hash >>> 27)) ^ (bytes[i] as number), 0x01000193);
  return hash >>> 0;
}

/** Aligned, so both ends hash words. */
const aligned = (bytes: Uint8Array): Uint8Array =>
  bytes.byteOffset % 4 === 0 ? bytes : new Uint8Array(bytes);

function writeAll(handle: Handle, bytes: Uint8Array, at: number): void {
  const wrote = handle.write(bytes as Uint8Array<ArrayBuffer>, { at });
  // Without room Chromium 148 throws nothing: it says 4294967288, which is -8.
  if (wrote !== bytes.length)
    throw new Error(`the browser's private storage did not take ${bytes.length} bytes: no room?`);
}

function writeAnswer(handle: Handle, number: number, answer: Uint8Array): void {
  const bytes = aligned(answer);
  writeAll(handle, bytes, HEAD);
  const head = new Uint32Array([number, bytes.length, hashOf(number, bytes)]);
  writeAll(handle, new Uint8Array(head.buffer), 0);
}

/** A program's own `navigator` may throw anything. */
function describe(error: unknown): string {
  try {
    return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  } catch {
    return 'an error without a text';
  }
}

// The owner.

/** One child's: an ended one may still run for a moment, and empty the file it has. */
interface Box {
  readonly file: FileSystemFileHandle;
  readonly handle: Handle;
  /** The newest question asked. */
  number: number;
  remove(): void;
}

/** What a child gets with its init: the file, or why there is none. */
export type ReplyFileOffer =
  | { readonly file: FileSystemFileHandle; readonly port: MessagePort }
  | { readonly refused: string };

const lockName = (realm: string) => `rifty-child-replies:${realm}`;
let made = 0;
/** Files still there after their children. */
const ended = new Set<string>();
type Owned = { readonly files: FileSystemDirectoryHandle; readonly realm: string };
let owned: Promise<Owned> | undefined;

/** This realm's name, held by a lock until the realm ends, however it ends. */
async function own(): Promise<Owned> {
  const { locks, storage } = navigator;
  const files = await (await storage.getDirectory()).getDirectoryHandle(DIRECTORY, {
    create: true,
  });
  const realm = crypto.randomUUID();
  await new Promise<void>((resolve, reject) => {
    locks
      .request(lockName(realm), { ifAvailable: true }, (lock) => {
        if (lock) resolve();
        else reject(new Error('another realm has the name of this one'));
        return lock && new Promise<never>(() => {});
      })
      .catch(reject);
  });
  void removeDead(files, realm).catch(() => {});
  return { files, realm };
}

/**
 * Of the realms that are gone: theirs is a name of ours whose lock nobody holds. To ask for a lock, or
 * for the list of them, ends a page the browser keeps for the back button: so only for a file that has
 * an answer in it, whole or not, or that nobody has touched for long.
 */
async function removeDead(files: FileSystemDirectoryHandle, own: string): Promise<void> {
  const entries = (
    files as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }
  ).entries();
  for await (const [name, handle] of entries) {
    const realm = NAME.exec(name)?.[1];
    if (realm === undefined || realm === own) continue;
    try {
      const file = await (handle as FileSystemFileHandle).getFile();
      const text = file.size > HEAD && new Uint8Array(await file.arrayBuffer()).some(Boolean);
      if (!text && Date.now() - file.lastModified < STALE_MS) continue;
      await navigator.locks.request(lockName(realm), { ifAvailable: true }, async (lock) => {
        if (lock) await files.removeEntry(name);
      });
    } catch {
      // Another realm removed it, or a handle of it is not closed yet: the next realm's.
    }
  }
}

async function makeBox(): Promise<Box> {
  owned ??= own().catch((error: unknown) => {
    owned = undefined; // The next child's to try.
    throw error;
  });
  const { files, realm } = await owned;
  made += 1;
  const name = `${realm}.${made}`;
  const file = await files.getFileHandle(name, { create: true });
  const handle = await openHandle(file).catch(async (error: unknown) => {
    await files.removeEntry(name).catch(() => {});
    throw error;
  });
  const remove = (): void => {
    try {
      handle.truncate(0);
      handle.write(new Uint8Array(ENDED.buffer), { at: 0 });
    } catch {
      // The site's data are cleared: the file is gone.
    } finally {
      handle.close();
    }
    // Refused while the child still has it open: empty by now, asked again at the next one's end.
    ended.add(name);
    for (const each of ended)
      files.removeEntry(each).then(
        () => ended.delete(each),
        () => {},
      );
  };
  try {
    if (handle.mode !== MODE) throw new Error(`no '${MODE}' file access in this browser`);
    writeAll(handle, new Uint8Array(KEPT_BYTES), 0);
    writeAnswer(handle, 0, GREETING);
    return { file, handle, number: 0, remove };
  } catch (error) {
    remove();
    throw error;
  }
}

export interface OwnerReplies {
  /** At once where this browser has no such file: a child's start is then what it was. */
  readonly offer: ReplyFileOffer | Promise<ReplyFileOffer>;
  end(): void;
}

/** What can be told without asking: `mode` came with `readwrite-unsafe` (Chromium 121). */
function unsupported(): string | undefined {
  try {
    if (!browserGlobals().navigator?.storage?.getDirectory || !navigator.locks)
      return 'this realm has no private file system';
    const { FileSystemSyncAccessHandle: Handle } = browserGlobals() as unknown as typeof globalThis;
    if (typeof Handle !== 'function' || !('mode' in Handle.prototype))
      return `this browser has no '${MODE}' file access`;
    return undefined;
  } catch (error) {
    return describe(error); // A program's own `navigator`.
  }
}

/** `hold`: keeps an answer the disk had no room for; the child asks for it. `failed`: no word reaches the child. */
export function offerReplyFile(
  answer: (question: Uint8Array) => Promise<Uint8Array>,
  hold: (number: number, answer: Uint8Array) => void,
  failed: (reason: string) => void,
): OwnerReplies {
  const missing = unsupported();
  if (missing !== undefined) return { offer: { refused: missing }, end() {} };
  let live = true;
  const offer = makeBox().then(
    (box): ReplyFileOffer => {
      if (!live) {
        box.remove();
        return { refused: 'the child ended' };
      }
      const channel = new HostChannel();
      ownTarget(channel.port1).onmessage = async (
        event: MessageEvent<{ number: number; bytes: Uint8Array }>,
      ) => {
        if (!live) return;
        const { number, bytes } = event.data;
        box.number = number;
        const reply = await answer(bytes);
        // The child gave up on it, or ended: the file is a later question's.
        if (!live || box.number !== number) return;
        try {
          writeAnswer(box.handle, number, reply);
        } catch {
          hold(number, reply);
          try {
            writeAnswer(box.handle, number, HELD);
          } catch (error) {
            failed(
              `child filesystem transport failed (${describe(error)}); mutation outcome unknown`,
            );
          }
        }
      };
      release = () => {
        channel.port1.close();
        box.remove();
      };
      return { file: box.file, port: channel.port2 };
    },
    (error: unknown): ReplyFileOffer => ({ refused: describe(error) }),
  );
  let release = (): void => {};
  return {
    offer,
    end() {
      if (!live) return;
      live = false;
      release();
    },
  };
}

// The child.

/** Which way its answers come, and why not by a file: for whoever asks this realm. */
export function sayReplyPath(refused: string | undefined): void {
  Object.defineProperty(realmRecord, Symbol.for('rifty.runtime-js.child-replies.v1'), {
    value: refused === undefined ? { path: 'file' } : { path: 'service-worker', refused },
    configurable: true,
  });
}

export type AskByFile = (question: Uint8Array) => Uint8Array | number | undefined;

/**
 * `undefined` from the asked: no answer in `timeoutMs`; a number: the owner holds the answer to that question. A
 * string: why there is no such way.
 */
export async function openReplyFile(
  offer: ReplyFileOffer | undefined,
  timeoutMs: number,
): Promise<AskByFile | string> {
  if (offer === undefined) return 'the owner offers none';
  if ('refused' in offer) return offer.refused;
  let handle: Handle | undefined;
  try {
    // Without isolation a realm may not make a SharedArrayBuffer, and may sleep on this one.
    const { WebAssembly: Wasm } = browserGlobals() as unknown as typeof globalThis;
    const memory = new Wasm.Memory({ initial: 1, maximum: 1, shared: true });
    const sleeping = new Int32Array(memory.buffer);
    wait(sleeping, 0, 0, 0);
    handle = await openHandle(offer.file);
    return askThrough(handle, offer.port, sleeping, timeoutMs);
  } catch (error) {
    offer.port.close();
    handle?.close();
    return describe(error);
  }
}

const gone = (): Error => new Error('child filesystem route is no longer live');

function askThrough(
  handle: Handle,
  port: MessagePort,
  sleeping: Int32Array,
  timeoutMs: number,
): AskByFile {
  let number = 0;
  const head = new Uint32Array(3);
  const headBytes = new Uint8Array(head.buffer);
  const read = handle.read.bind(handle);
  const write = handle.write.bind(handle);
  const truncate = handle.truncate.bind(handle);
  const getSize = handle.getSize.bind(handle);
  const send = port.postMessage.bind(port);
  let ended = false;
  const take = (): Uint8Array | undefined => {
    if (read(headBytes, { at: 0 }) !== HEAD) return undefined;
    ended = head[0] === ENDED[0] && head[1] === ENDED[1];
    if (ended) throw gone();
    if (head[0] !== number) return undefined;
    const length = head[1] as number;
    if (length > getSize() - HEAD) return undefined;
    const answer = new Uint8Array(length);
    if (read(answer, { at: HEAD }) !== length || hashOf(number, answer) !== head[2])
      return undefined;
    return answer;
  };
  if (take()?.length !== GREETING.length)
    throw new Error('the file does not show what the owner wrote');
  const zeros = new Uint8Array(KEPT_BYTES);
  const { buffer } = zeros;
  /** Of an answer it gave up on, or one without room, any length may be there. */
  let late = false;
  /** Nothing of a project stays on the disk. */
  const empty = (length: number): void => {
    const all = late || HEAD + length > KEPT_BYTES;
    if (all) truncate(KEPT_BYTES);
    write(all ? zeros : new Uint8Array(buffer, 0, HEAD + length), { at: 0 });
    late = false;
  };
  empty(GREETING.length);
  return (question) => {
    if (ended) throw gone();
    // 0 is no question's.
    number = (number % 0xffffffff) + 1;
    send({ number, bytes: question });
    const began = now();
    for (;;) {
      const answer = take();
      if (answer) {
        // The owner writes next for the next question.
        const held = answer.length === 0;
        late ||= held;
        empty(answer.length);
        return held ? number : answer;
      }
      const waited = now() - began;
      if (waited > timeoutMs) {
        late = true;
        return undefined;
      }
      // An idle owner answers within the first; a busy one costs a look a millisecond.
      if (waited > 0.2) wait(sleeping, 0, 0, min(1, waited / 8));
    }
  };
}
