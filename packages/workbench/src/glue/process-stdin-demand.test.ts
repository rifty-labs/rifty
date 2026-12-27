import { Duplex, type StdinState, realmRecord } from '@riftydev/io';
import { WorkerInput } from '@riftydev/kernel/internal';
import { installInputStream, makeStdinReader } from '@riftydev/runtime-js/internal';
import { TerminalLineDiscipline } from '@riftydev/shell';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Backlog terminal/stdin-read-demand: a process shows demand on its real kernel input only while it
// reads (Node: libuv reads a tty fd only between readStart and readStop). Real reader, real
// `process.stdin` Duplex, real `WorkerInput`, real discipline; only the sync RPC between them is a
// direct call (its `unwant` op: e2e `terminal-stdin-read-demand`).

const INHERIT_STDIN = Symbol.for('rifty.runtime-js.process-stdin-inherit.v2');
const STDIN_FD = Symbol.for('rifty.runtime-js.stdin-fd.v1');
type Inherited = { read(signal: AbortSignal, length: number): Promise<Uint8Array | null> };
type FdRead = {
  read(length: number, callback: (error: Error | null, bytes?: Uint8Array) => void): void;
  waitSync(ms: number): StdinState;
};

const closers: Array<() => void> = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

function guestOnTerminal({ installed = true } = {}) {
  const tty = new TerminalLineDiscipline({ echo: () => {}, signal: () => {}, refuse: () => {} });
  const channel = new MessageChannel();
  const input = new WorkerInput(() => channel.port2.postMessage({ kind: 'stdin:ready' }));
  channel.port1.addEventListener('message', () => steps++);
  input.attach(tty, (error) => {
    throw error;
  });
  let unwants = 0;
  const reader = makeStdinReader(channel.port1, true, {
    read: (length, wait) => {
      steps++;
      if (wait) throw new Error('in-process: no blocking read');
      return input.read(length, false) as Uint8Array | null;
    },
    unwant: () => {
      unwants++;
      input.unwant();
    },
    ready: () => input.ready() as StdinState,
    file: () => input.file(),
    close: () => input.close(),
  });
  const proc = { stdin: reader.stdin as unknown, nextTick: (fn: () => void) => queueMicrotask(fn) };
  if (installed) installInputStream(proc, Duplex);
  const stdin = proc.stdin as NodeJS.ReadableStream & Record<symbol, unknown>;
  // Through the reader's fd 0, as the process does: a pump it still has queued then reads nothing.
  const fd0 = stdin[STDIN_FD] as { readonly closed: boolean; close(): void };
  closers.push(() => {
    if (!fd0.closed) fd0.close();
    channel.port2.close();
  });
  const type = (keys: string) => tty.write(new TextEncoder().encode(keys), () => {});
  return { stdin, tty, type, unwants: () => unwants };
}

/** What the reader did so far: a `stdin:ready` delivered, a read of the kernel input. */
let steps = 0;
/**
 * Until the reader is still. Each of its steps is one port message from the last; between two
 * immediates the loop polls once, so a message already posted is delivered.
 */
async function turn(): Promise<void> {
  let before: number;
  do {
    before = steps;
    for (let i = 0; i < 2; i++) await new Promise((resolve) => setImmediate(resolve));
  } while (steps !== before);
}
const text = (chunk: unknown) => Buffer.from(chunk as Uint8Array).toString();

describe('process.stdin read demand on a terminal', () => {
  it('a process that never touches stdin leaves typed input in the terminal', async () => {
    const { tty, type } = guestOnTerminal();
    type('yes\r');
    await turn();
    expect(tty.unread).toBe(4);
  });

  it('a flowing stream takes a line; pause() with its next read asked leaves the next line', async () => {
    const { stdin, tty, type } = guestOnTerminal();
    const got: string[] = [];
    stdin.on('data', (chunk) => got.push(text(chunk)));
    await turn();
    type('one\r');
    await turn();
    expect(got).toEqual(['one\n']);
    await turn(); // the stream has asked again
    stdin.pause();
    await turn();
    type('two\r');
    await turn();
    expect(tty.unread).toBe(4); // Node (later-pause): the next command reads "two\n"
    stdin.resume();
    await turn();
    expect(got).toEqual(['one\n', 'two\n']);
    expect(tty.unread).toBe(0);
  });

  it('raw keys typed while a stream is paused arrive in one read', async () => {
    const { stdin, tty, type } = guestOnTerminal();
    tty.setRaw(true);
    const got: string[] = [];
    stdin.on('data', (chunk) => got.push(Buffer.from(chunk as Uint8Array).toString('hex')));
    await turn();
    stdin.pause();
    await turn();
    for (const key of ['a', 'b', 'c']) type(key);
    await turn();
    expect(tty.unread).toBe(3);
    stdin.resume();
    await turn();
    expect(got).toEqual(['616263']); // Node (rawpause): ["616263"]
  });

  it('the bare stdin emitter withdraws its ask on pause()', async () => {
    const { stdin, tty, type } = guestOnTerminal({ installed: false });
    stdin.on('data', () => {});
    await turn();
    stdin.pause();
    await turn();
    type('two\r');
    await turn();
    expect(tty.unread).toBe(4);
  });

  // Declared (backlog terminal/stdin-read-demand): a flowing stream's ask stands while its
  // JavaScript runs. Node (busy-then-pause): the tty keeps the line for the next command.
  it('a line released before a flowing stream pauses in the same turn moves to it (declared)', async () => {
    const { stdin, tty, type } = guestOnTerminal();
    const got: string[] = [];
    stdin.on('data', (chunk) => got.push(text(chunk)));
    await turn();
    type('two\r');
    stdin.pause();
    await turn();
    expect(tty.unread).toBe(0); // Node: 4
    stdin.resume();
    await turn();
    expect(got).toEqual(['two\n']);
  });

  it('a pause in the data callback sends no withdrawal: the read that served it ended the ask', async () => {
    const { stdin, type, unwants } = guestOnTerminal();
    stdin.once('data', () => stdin.pause());
    await turn();
    type('one\r');
    await turn();
    expect(unwants()).toBe(0); // each withdrawal is a sync RPC to the owner
  });

  it('pause() with an fs.read(0) outstanding keeps asking for that read only', async () => {
    const { stdin, tty, type } = guestOnTerminal();
    stdin.on('data', () => {});
    await turn(); // the flowing stream asks
    const fd = stdin[STDIN_FD] as FdRead;
    const done = new Promise<Uint8Array | undefined>((resolve, reject) =>
      fd.read(1, (error, bytes) => (error ? reject(error) : resolve(bytes))),
    );
    stdin.pause();
    await turn();
    type('abc\r');
    expect(text(await done)).toBe('a');
    await turn();
    expect(tty.unread).toBe(3);
  });

  it('a cooked ^D answers one fs.read(0) with 0; the next read takes the next line', async () => {
    const { stdin, type } = guestOnTerminal();
    const fd = stdin[STDIN_FD] as FdRead;
    const read = () =>
      new Promise<Uint8Array | undefined>((resolve, reject) =>
        fd.read(100, (error, bytes) => (error ? reject(error) : resolve(bytes))),
      );
    const first = read();
    await turn();
    type('\x04');
    expect((await first)?.length).toBe(0); // Node (asynctwice): first 0
    const second = read();
    await turn();
    type('z\r');
    expect(text(await second)).toBe('z\n'); // Node: second 2 7a0a
  });

  it('a cooked ^D answers a waiting fs.read(0) alone; a flowing stream reads on', async () => {
    const { stdin, type } = guestOnTerminal();
    const fd = stdin[STDIN_FD] as FdRead;
    const first = new Promise<Uint8Array | undefined>((resolve, reject) =>
      fd.read(100, (error, bytes) => (error ? reject(error) : resolve(bytes))),
    );
    const got: string[] = [];
    let ended = false;
    stdin.on('data', (chunk) => got.push(text(chunk)));
    stdin.on('end', () => {
      ended = true;
    });
    await turn();
    type('\x04');
    expect((await first)?.length).toBe(0); // Node: fd 0
    await turn();
    type('z\r');
    await turn();
    expect(ended).toBe(false);
    expect(got).toEqual(['z\n']); // Node: data 7a0a
  });

  it('a cooked ^D ends a flowing stream', async () => {
    const { stdin, type } = guestOnTerminal();
    let ended = false;
    stdin.on('data', () => {});
    stdin.on('end', () => {
      ended = true;
    });
    await turn();
    type('\x04');
    await turn();
    expect(ended).toBe(true); // Node (streamthenfd): end
  });

  it('fs.read(0) takes its length; the rest of the line stays in the terminal', async () => {
    const { stdin, tty, type } = guestOnTerminal();
    const fd = stdin[STDIN_FD] as FdRead;
    const done = new Promise<Uint8Array | undefined>((resolve, reject) =>
      fd.read(1, (error, bytes) => (error ? reject(error) : resolve(bytes))),
    );
    await turn();
    type('abc\r');
    expect(text(await done)).toBe('a'); // Node (short-read): 61, the next command reads "bc\n"
    await turn();
    expect(tty.unread).toBe(3);
  });
});

/** A child on the process's stdin as an inherited fd: its real kernel input, attached as the kernel does. */
function inheritingChild(stdin: Record<symbol, unknown>, length = 100) {
  let wake = (): void => {};
  const input = new WorkerInput(() => wake());
  input.attach(stdin[INHERIT_STDIN] as Inherited, (error) => {
    throw error;
  });
  closers.push(() => input.close());
  const got: string[] = [];
  return {
    input,
    got,
    /** Bytes or EOF reaching its kernel input next. */
    arrival: () =>
      new Promise<void>((resolve) => {
        wake = resolve;
      }),
    /** One poll, as the child's stream reads: bytes it finds, or its demand left standing. */
    read() {
      const bytes = input.read(length, false);
      if (bytes instanceof Uint8Array) got.push(bytes.length ? text(bytes) : '<eof>');
      return bytes;
    },
  };
}

// Backlog terminal/stdin-read-demand PR 3: a child inheriting stdin reads the parent's input on
// its own demand (Node shares fd 0): bytes it leaves stay for the next reader.
describe("an inheriting child reads its parent's stdin on demand", () => {
  it('a child that never reads leaves typed input in the terminal', async () => {
    const { stdin, tty, type } = guestOnTerminal();
    inheritingChild(stdin);
    await turn();
    type('yes\r');
    await turn();
    expect(tty.unread).toBe(4); // Node (async-child-noread): the next command reads "yes\n"
  });

  it('a child read takes its length; the rest stays in the terminal', async () => {
    const { stdin, tty, type } = guestOnTerminal();
    const child = inheritingChild(stdin, 1);
    expect(child.read()).toBeNull();
    await turn();
    type('abc\r');
    await turn();
    child.read();
    expect(child.got).toEqual(['a']);
    expect(tty.unread).toBe(3);
  });

  it('a child that exits with its read in flight leaves the line for the next reader', async () => {
    const { stdin, tty, type } = guestOnTerminal();
    const child = inheritingChild(stdin);
    expect(child.read()).toBeNull();
    await turn();
    child.input.close(); // its Worker ended: the kernel closes its input
    await turn();
    type('yes\r');
    await turn();
    expect(tty.unread).toBe(4);
    const fd = stdin[STDIN_FD] as FdRead;
    const next = new Promise<Uint8Array | undefined>((resolve, reject) =>
      fd.read(100, (error, bytes) => (error ? reject(error) : resolve(bytes))),
    );
    expect(text(await next)).toBe('yes\n');
  });

  it('raw keys typed after a raw child died stay for the next reader', async () => {
    const { stdin, tty, type } = guestOnTerminal();
    tty.setRaw(true); // its setRawMode; a SIGKILL death resets nothing (Node: ipc kill)
    const child = inheritingChild(stdin);
    expect(child.read()).toBeNull();
    await turn();
    child.input.close();
    await turn();
    type('k');
    await turn();
    expect(tty.unread).toBe(1);
    const fd = stdin[STDIN_FD] as FdRead;
    const next = new Promise<Uint8Array | undefined>((resolve, reject) =>
      fd.read(100, (error, bytes) => (error ? reject(error) : resolve(bytes))),
    );
    expect(text(await next)).toBe('k');
  });

  it('a parent and a child both reading: each line reaches one of them, once', async () => {
    const { stdin, tty, type } = guestOnTerminal();
    const parent: string[] = [];
    stdin.on('data', (chunk) => parent.push(text(chunk)));
    const child = inheritingChild(stdin);
    expect(child.read()).toBeNull();
    await turn();
    type('one\r');
    await turn();
    child.read();
    type('two\r'); // the child is not reading
    await turn();
    expect(child.read()).toBeNull();
    await turn();
    type('three\r');
    await turn();
    child.read();
    expect({ parent, child: child.got }).toEqual({
      parent: ['two\n'],
      child: ['one\n', 'three\n'],
    });
    expect(tty.unread).toBe(0);
  });

  // Node (inherit-dup, two `stdio: 'inherit'` readers, `abc⏎` once): one child gets it, the other none.
  it('two reading children: a line reaches one of them', async () => {
    const { stdin, tty, type } = guestOnTerminal();
    const first = inheritingChild(stdin);
    const second = inheritingChild(stdin);
    expect(first.read()).toBeNull();
    expect(second.read()).toBeNull();
    await turn();
    type('abc\r');
    await turn();
    first.read();
    second.read();
    expect([...first.got, ...second.got]).toEqual(['abc\n']);
    expect(tty.unread).toBe(0);
  });

  // Node (short-read, a 100-byte reader gone): the 1-byte read takes `a`, the next command `bc\n`.
  it('a child that leaves ahead of a shorter read leaves the rest of the line in the terminal', async () => {
    const { stdin, tty, type } = guestOnTerminal();
    const first = inheritingChild(stdin, 100);
    const second = inheritingChild(stdin, 1);
    expect(first.read()).toBeNull();
    expect(second.read()).toBeNull();
    await turn();
    first.input.close();
    const arrived = second.arrival();
    type('abc\r');
    await arrived;
    second.read();
    expect(second.got).toEqual(['a']);
    expect(tty.unread).toBe(3);
  });

  it('a short child read that leaves hands the next read its whole line', async () => {
    const { stdin, tty, type } = guestOnTerminal();
    const first = inheritingChild(stdin, 1);
    const second = inheritingChild(stdin, 100);
    expect(first.read()).toBeNull();
    expect(second.read()).toBeNull();
    await turn();
    first.input.close();
    const arrived = second.arrival();
    type('hello\r');
    await arrived;
    second.read();
    expect(second.got).toEqual(['hello\n']); // Node: a canonical read(100) takes the whole line
    expect(tty.unread).toBe(0);
  });

  it("a short child read that leaves hands the parent's stream its whole line", async () => {
    const { stdin, type } = guestOnTerminal();
    const first = new Promise((resolve) => stdin.once('data', (chunk) => resolve(text(chunk))));
    stdin.on('data', () => {});
    const child = inheritingChild(stdin, 1);
    expect(child.read()).toBeNull();
    await turn();
    child.input.close();
    await turn();
    type('hello\r');
    expect(await first).toBe('hello\n'); // Node: one 'data' per canonical line
  });

  it("a line typed as a short child read leaves reaches the parent's stream whole", async () => {
    const { stdin, type } = guestOnTerminal();
    const first = new Promise((resolve) => stdin.once('data', (chunk) => resolve(text(chunk))));
    stdin.on('data', () => {});
    const child = inheritingChild(stdin, 1);
    expect(child.read()).toBeNull();
    await turn();
    child.input.close();
    type('hello\r'); // before the parent's next I/O turn
    expect(await first).toBe('hello\n'); // Node: one 'data' per canonical line
  });

  it("a child that leaves while the parent's stream reads keeps the stream asking", async () => {
    const { stdin, tty, type } = guestOnTerminal();
    const got: string[] = [];
    stdin.on('data', (chunk) => got.push(text(chunk)));
    const child = inheritingChild(stdin);
    expect(child.read()).toBeNull();
    await turn();
    child.input.close();
    await turn();
    type('two\r');
    await turn();
    expect(got).toEqual(['two\n']);
    expect(tty.unread).toBe(0);
  });

  it('a parent that pauses its own stream keeps asking for its reading child', async () => {
    const { stdin, type, unwants } = guestOnTerminal();
    stdin.on('data', () => {});
    const child = inheritingChild(stdin);
    expect(child.read()).toBeNull();
    await turn();
    stdin.pause();
    await turn();
    type('yes\r');
    await turn();
    child.read();
    expect(child.got).toEqual(['yes\n']);
    expect(unwants()).toBe(0); // no withdrawal while the child still reads
  });

  it("the terminal hanging up mid-read (tab closed) ends the child's input", async () => {
    const { stdin, tty } = guestOnTerminal();
    const child = inheritingChild(stdin);
    expect(child.read()).toBeNull();
    await turn();
    tty.end(() => {});
    await turn();
    child.read();
    expect(child.read()).toBeNull(); // asks again: an ended source answers every read so
    await turn();
    child.read();
    expect(child.got).toEqual(['<eof>', '<eof>']);
  });

  // Declared (compat process.md): a ^D that ended the parent's flowing stream latches its fd 0 for
  // descriptor reads, an inheriting child's too. Node: the child's readSync(0) takes `z\n`.
  it("a ^D that ended the parent's stream ends an inheriting child's reads (declared)", async () => {
    const { stdin, tty, type } = guestOnTerminal();
    const ended = new Promise((resolve) => stdin.on('end', resolve));
    stdin.on('data', () => {});
    type('\x04');
    await ended;
    const child = inheritingChild(stdin);
    expect(child.read()).toBeNull();
    await turn();
    type('z\r');
    await turn();
    child.read();
    expect(child.got).toEqual(['<eof>']);
    expect(tty.unread).toBe(2);
  });

  it("a cooked ^D answers one child read; the child's next and then the parent's take the next lines", async () => {
    const { stdin, tty, type } = guestOnTerminal();
    const child = inheritingChild(stdin);
    expect(child.read()).toBeNull();
    await turn();
    type('\x04');
    await turn();
    child.read();
    expect(child.read()).toBeNull(); // the next read goes on
    await turn();
    type('z\r');
    await turn();
    child.read();
    expect(child.got).toEqual(['<eof>', 'z\n']); // Node (inh-twice): first 0, second 2 7a0a
    child.input.close();
    const fd = stdin[STDIN_FD] as FdRead;
    const next = new Promise<Uint8Array | undefined>((resolve, reject) =>
      fd.read(100, (error, bytes) => (error ? reject(error) : resolve(bytes))),
    );
    await turn();
    type('w\r');
    expect(text(await next)).toBe('w\n'); // Node: parent 2 770a
    expect(tty.unread).toBe(0);
  });
});

describe('a poll of stdin that blocks its thread', () => {
  it('unwinds once a signal has ended the program', async () => {
    const { KERNEL_GUEST_DEATH_KEY, watchGuestDeath } = await vi.importActual<{
      KERNEL_GUEST_DEATH_KEY: string;
      watchGuestDeath(told: () => boolean): void;
    }>('../../../kernel/src/shared-globals.ts');
    closers.push(() => Reflect.deleteProperty(realmRecord, KERNEL_GUEST_DEATH_KEY));
    let dead = false;
    watchGuestDeath(() => dead);
    let asked = 0;
    const { stdin } = makeStdinReader(undefined, true, {
      read: () => null,
      file: () => false,
      unwant: () => {},
      ready: () => {
        dead = ++asked === 2; // The key lands while the poll waits.
        return 'none';
      },
      close: () => {},
    });
    const fd = (stdin as unknown as Record<symbol, unknown>)[STDIN_FD] as FdRead;
    expect(() => fd.waitSync(1_000)).toThrow('died of a signal');
    expect(asked).toBe(2);
  });
});
