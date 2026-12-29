/**
 * ADR-0737, both ends of a child's reply file. The origin's private storage is an absent browser API in
 * Node: this one keeps bytes, a quota and who has a file open. In Chromium, a killed tab, a full disk,
 * another tab and the Back button: tests/no-coi/no-coi-child-replies.fault.spec.ts.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

class PrivateFile {
  bytes: Uint8Array = new Uint8Array(0);
  open = 0;
  lastModified = Date.now();
  /** What the next looks at the file find, before what it holds. */
  readonly looks: Uint8Array[] = [];
  async createSyncAccessHandle() {
    this.open += 1;
    return new SyncAccessHandle(this);
  }
  getFile = async () =>
    Object.assign(new Blob([this.bytes as Uint8Array<ArrayBuffer>]), {
      lastModified: this.lastModified,
    });
}
const KEPT = 64 * 1024;
const { Uint32Array: Words } = globalThis;
let quota = Number.POSITIVE_INFINITY;
class SyncAccessHandle {
  constructor(private readonly file: PrivateFile) {}
  get mode() {
    return 'readwrite-unsafe';
  }
  getSize = () => this.file.bytes.length;
  read = (into: Uint8Array, { at }: { at: number }) => {
    if (at === 0) this.file.bytes = this.file.looks.shift() ?? this.file.bytes;
    const part = this.file.bytes.subarray(at, at + into.length);
    into.set(part);
    return part.length;
  };
  write = (from: Uint8Array, { at }: { at: number }) => {
    const size = Math.max(this.file.bytes.length, at + from.length);
    // As Chromium 148 says it.
    if (size > this.file.bytes.length && size > quota) return 2 ** 32 - 8;
    const bytes = new Uint8Array(size);
    bytes.set(this.file.bytes);
    bytes.set(from, at);
    this.file.bytes = bytes;
    return from.length;
  };
  truncate = (size: number) => {
    this.file.bytes = this.file.bytes.slice(0, size);
  };
  close = () => {
    this.file.open -= 1;
  };
}

let files: Map<string, PrivateFile>;
let taken = false;
const directory = {
  getDirectoryHandle: async () => {
    if (taken) throw new DOMException('a file has this name', 'TypeMismatchError');
    return directory;
  },
  getFileHandle: async (name: string) => {
    const file = files.get(name) ?? new PrivateFile();
    files.set(name, file);
    return file;
  },
  removeEntry: async (name: string) => {
    if (files.get(name)?.open) throw new DOMException('open', 'NoModificationAllowedError');
    files.delete(name);
  },
  entries: () => files.entries(),
};

const ends: (() => void)[] = [];
/** Each call is another tab's realm. */
async function realm(
  answer: (question: Uint8Array) => Promise<Uint8Array> = async (question) => question,
  failed: (reason: string) => void = () => {},
  hold: (number: number, answer: Uint8Array) => void = () => {},
) {
  vi.resetModules();
  const { offerReplyFile, openReplyFile } = await import('./child-reply-file.ts');
  const { offer, end } = offerReplyFile(answer, hold, failed);
  ends.push(end);
  return { offer: await offer, end, openReplyFile };
}
/** Its owner's answer to question `number`, as the file holds it. */
async function framed(
  made: Awaited<ReturnType<typeof realm>>,
  number: number,
  question: Uint8Array,
) {
  const { offer } = made;
  if ('refused' in offer) throw new Error(offer.refused);
  const file = offer.file as unknown as PrivateFile;
  offer.port.postMessage({ number, bytes: question });
  await vi.waitFor(() => expect(new Uint32Array(file.bytes.slice(0, 4).buffer)[0]).toBe(number));
  return file.bytes.slice();
}
const bytes = (text: string) => new TextEncoder().encode(text);

beforeEach(() => {
  files = new Map();
  vi.stubGlobal('FileSystemSyncAccessHandle', SyncAccessHandle);
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: { getDirectory: async () => directory },
  });
});
afterEach(() => {
  quota = Number.POSITIVE_INFINITY;
  taken = false;
  for (const end of ends.splice(0)) end();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'storage');
});

it('a child takes only a whole answer to the question it asked, and leaves nothing of it', async () => {
  const made = await realm();
  if ('refused' in made.offer) throw new Error(made.offer.refused);
  const file = made.offer.file as unknown as PrivateFile;
  const port = { postMessage() {}, close() {} } as unknown as MessagePort;
  const ask = await made.openReplyFile({ ...made.offer, port }, 40);
  if (typeof ask === 'string') throw new Error(ask);
  expect(file.bytes).toEqual(new Uint8Array(KEPT));
  expect(ask(bytes('one'))).toBeUndefined();
  // It comes too late, and is found by the next question.
  await framed(made, 1, bytes('one, and longer than the answer taken next'));
  expect(ask(bytes('two'))).toBeUndefined();
  const whole = await framed(made, 3, bytes('the third answer'));
  const torn = whole.slice();
  torn[20] = 0;
  file.looks.push(new Uint8Array(0), whole.slice(0, 12), torn, whole.slice(0, 20), whole);
  // A program tries its polyfills.
  const { imul } = Math;
  Reflect.deleteProperty(Math, 'imul');
  vi.stubGlobal('Uint32Array', undefined);
  try {
    expect(ask(bytes('three'))).toEqual(bytes('the third answer'));
  } finally {
    Math.imul = imul;
    vi.stubGlobal('Uint32Array', Words);
  }
  expect([file.looks, file.bytes.filter(Boolean)]).toEqual([[], new Uint8Array(0)]);
  file.looks.push(await framed(made, 4, new Uint8Array(2 * KEPT).fill(7)));
  expect(ask(bytes('four'))).toHaveLength(2 * KEPT);
  expect(file.bytes).toEqual(new Uint8Array(KEPT));
});

it('an answer without room is held for the child, told by its number; without room for that, the child ends', async () => {
  const [hold, failed] = [vi.fn(), vi.fn()];
  const made = await realm(
    async ([length]) => new Uint8Array((length as number) * KEPT),
    failed,
    hold,
  );
  if ('refused' in made.offer) throw new Error(made.offer.refused);
  const file = made.offer.file as unknown as PrivateFile;
  const port = { postMessage() {}, close() {} } as unknown as MessagePort;
  const ask = await made.openReplyFile({ ...made.offer, port }, 40);
  if (typeof ask === 'string') throw new Error(ask);
  quota = KEPT;
  await framed(made, 1, Uint8Array.of(2));
  expect(hold.mock.calls).toEqual([[1, new Uint8Array(2 * KEPT)]]);
  // What a disk took of it before it said no.
  file.bytes[500] = 7;
  expect(ask(Uint8Array.of(2))).toBe(1);
  expect(file.bytes).toEqual(new Uint8Array(KEPT));
  expect(failed).not.toHaveBeenCalled();
  // The user cleared the site's data.
  quota = 0;
  file.bytes = new Uint8Array(0);
  made.offer.port.postMessage({ number: 2, bytes: Uint8Array.of(1) });
  await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
});

it('no room at the start, the name taken, or no such handles: the child is told why and leaves no file', async () => {
  quota = 1000;
  expect((await realm()).offer).toEqual({
    refused: "Error: the browser's private storage did not take 65536 bytes: no room?",
  });
  await vi.waitFor(() => expect(files.size).toBe(0));
  // The host page's own file by the directory's name.
  taken = true;
  expect((await realm()).offer).toEqual({ refused: 'TypeMismatchError: a file has this name' });
  vi.stubGlobal('FileSystemSyncAccessHandle', class {});
  expect((await realm()).offer).toEqual({
    refused: "this browser has no 'readwrite-unsafe' file access",
  });
});

it('nothing is written for a child that ended or asked again', async () => {
  const answers: (() => void)[] = [];
  const made = await realm(
    (question) => new Promise((resolve) => answers.push(() => resolve(question))),
  );
  if ('refused' in made.offer) throw new Error(made.offer.refused);
  const { file, port } = made.offer as unknown as { file: PrivateFile; port: MessagePort };
  file.bytes = new Uint8Array(0);
  for (const number of [1, 2]) port.postMessage({ number, bytes: bytes(`q${number}`) });
  await vi.waitFor(() => expect(answers).toHaveLength(2));
  answers[0]?.();
  await new Promise(setImmediate);
  expect(file.bytes).toHaveLength(0);
  made.end();
  answers[1]?.();
  await new Promise(setImmediate);
  expect([new Uint32Array(file.bytes.buffer), file.open]).toEqual([Uint32Array.of(0, 1, 0), 0]);
  expect(files.size).toBe(0);
});

// Chromium lets a Worker that waits by looking run 2 s after `terminate()`.
it('a child ended while it waits waits no more, nor asks again', async () => {
  const made = await realm();
  if ('refused' in made.offer) throw new Error(made.offer.refused);
  const { file } = made.offer as unknown as { file: PrivateFile };
  const send = vi.fn(() => file.looks.push(file.bytes.slice(), ...marks));
  const port = { postMessage: send, close() {} } as unknown as MessagePort;
  const ask = await made.openReplyFile({ ...made.offer, port }, 40);
  if (typeof ask === 'string') throw new Error(ask);
  made.end();
  const marks = [file.bytes.slice()];
  file.bytes = new Uint8Array(KEPT);
  for (const question of ['waiting', 'after'])
    expect(() => ask(bytes(question))).toThrow('child filesystem route is no longer live');
  expect(send).toHaveBeenCalledTimes(1);
});

it('a new tab removes what a dead one left, and nothing of a living one or of another owner', async () => {
  const left = (name: string, text: string, age = 0) => {
    const file = new PrivateFile();
    file.bytes = bytes(text);
    file.lastModified -= age;
    files.set(name, file);
  };
  const living = await realm();
  const [living1] = files.keys();
  const dead = (n: number) => `00000000-0000-4000-8000-00000000000${n}.1`;
  left(dead(1), '\u0001\0\0\0 an answer');
  left(dead(2), '\0\0\0\0');
  // Killed between the text and its head.
  left(dead(4), `${'\0'.repeat(12)}text`);
  left(dead(3), '', 61 * 60_000);
  // A child's that ended.
  left(dead(5), '\0\0\0\0\u0001\0\0\0\0\0\0\0');
  left('notes.txt', 'not ours');
  await realm();
  await vi.waitFor(() =>
    expect([1, 3, 4].map((n) => files.has(dead(n)))).toEqual([false, false, false]),
  );
  // An empty one is not asked about for an hour: to ask ends a page kept for Back.
  expect([dead(2), dead(5), 'notes.txt', living1 as string].map((name) => files.has(name))).toEqual(
    [true, true, true, true],
  );
  living.end();
});

it('one that could not take its name or its directory tries again at the next child', async () => {
  vi.resetModules();
  const { offerReplyFile } = await import('./child-reply-file.ts');
  const child = async () => {
    const { offer, end } = offerReplyFile(async (question) => question, vi.fn(), vi.fn());
    ends.push(end);
    return await offer;
  };
  const uuid = vi.spyOn(crypto, 'randomUUID');
  const name = '11111111-1111-4111-8111-111111111111';
  // A program's own, or another tab has it: never waited for.
  uuid.mockReturnValueOnce(name);
  let free = () => {};
  const lock = `rifty-child-replies:${name}`;
  await new Promise<void>((held) => {
    void navigator.locks.request(lock, () => {
      held();
      return new Promise<void>((resolve) => {
        free = resolve;
      });
    });
  });
  expect(await child()).toEqual({ refused: 'Error: another realm has the name of this one' });
  taken = true;
  expect(await child()).toEqual({ refused: 'TypeMismatchError: a file has this name' });
  taken = false;
  expect(await child()).toHaveProperty('file');
  free();
  uuid.mockRestore();
});
