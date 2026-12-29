/**
 * ADR-0737, both ends of a child's reply file. The origin's private storage is an absent browser API in
 * Node: this one keeps bytes, a quota and who has a file open. In Chromium, a killed tab, a full disk,
 * another tab and the Back button: tests/no-coi/no-coi-child-replies.fault.spec.ts.
 */
import { decodeReply } from '@riftydev/kernel';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

class PrivateFile {
  bytes = new Uint8Array(0);
  open = 0;
  lastModified = Date.now();
  /** What the next looks at the file find, before what it holds. */
  readonly looks: Uint8Array[] = [];
  async createSyncAccessHandle() {
    this.open += 1;
    return new SyncAccessHandle(this);
  }
  getFile = async () => ({ size: this.bytes.length, lastModified: this.lastModified });
}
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
    if (size > quota) throw new DOMException('no room', 'QuotaExceededError');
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
) {
  vi.resetModules();
  const { offerReplyFile, openReplyFile } = await import('./child-reply-file.ts');
  const { offer, end } = offerReplyFile(answer, failed);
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
  expect(file.bytes).toHaveLength(0);
  expect(ask(bytes('one'))).toBeUndefined();
  // It comes too late, and is found by the next question.
  await framed(made, 1, bytes('one'));
  expect(ask(bytes('two'))).toBeUndefined();
  const whole = await framed(made, 3, bytes('the third answer'));
  const torn = whole.slice();
  torn[torn.length - 1] = 0;
  file.looks.push(new Uint8Array(0), whole.slice(0, 12), torn, whole.slice(0, -1), whole);
  expect(ask(bytes('three'))).toEqual(bytes('the third answer'));
  expect([file.looks, file.bytes.length]).toEqual([[], 0]);
});

it('an answer without room is an error whose outcome is unknown; without room for that, the child ends', async () => {
  const failed = vi.fn();
  const made = await realm(async () => new Uint8Array(1000), failed);
  if ('refused' in made.offer) throw new Error(made.offer.refused);
  // As a child empties it at its start.
  (made.offer.file as unknown as PrivateFile).bytes = new Uint8Array(0);
  quota = 500;
  const error = decodeReply((await framed(made, 1, bytes('q'))).slice(12));
  expect(error).toMatchObject({
    ok: false,
    error: { message: expect.stringMatching(/QuotaExceededError.*mutation outcome unknown/) },
  });
  expect(failed).not.toHaveBeenCalled();
  quota = 0;
  made.offer.port.postMessage({ number: 2, bytes: bytes('q') });
  await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
});

it('no room at the start, the name taken, or no such handles: the child is told why and leaves no file', async () => {
  quota = 1000;
  expect((await realm()).offer).toEqual({ refused: 'QuotaExceededError: no room' });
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
  expect([file.bytes.length, file.open]).toEqual([0, 0]);
  expect(files.size).toBe(0);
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
  left(dead(1), 'an answer');
  left(dead(2), '');
  left(dead(3), '', 61 * 60_000);
  left('notes.txt', 'not ours');
  await realm();
  await vi.waitFor(() => expect([files.has(dead(1)), files.has(dead(3))]).toEqual([false, false]));
  // An empty one is not asked about for an hour: to ask ends a page kept for Back.
  expect([dead(2), 'notes.txt', living1 as string].map((name) => files.has(name))).toEqual([
    true,
    true,
    true,
  ]);
  living.end();
});
