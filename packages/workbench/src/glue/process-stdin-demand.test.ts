import { Duplex } from '@riftydev/io';
import { WorkerInput } from '@riftydev/kernel/internal';
import { installInputStream, makeStdinReader } from '@riftydev/runtime-js/internal';
import { TerminalLineDiscipline } from '@riftydev/shell';
import { afterEach, describe, expect, it } from 'vitest';

// Backlog terminal/stdin-read-demand: a process shows demand on its real kernel input only while it
// reads (Node: libuv reads a tty fd only between readStart and readStop). Real reader, real
// `process.stdin` Duplex, real `WorkerInput`, real discipline; only the sync RPC between them is a
// direct call (its `unwant` op: e2e `terminal-stdin-read-demand`).

const INHERIT_STDIN = Symbol.for('rifty.runtime-js.process-stdin-inherit.v1');
const STDIN_FD = Symbol.for('rifty.runtime-js.stdin-fd.v1');
type Inherit = (inheritor: { data(chunk: unknown): void; end(): void }) => () => void;
type FdRead = {
  read(length: number, callback: (error: Error | null, bytes?: Uint8Array) => void): void;
};

const closers: Array<() => void> = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

function guestOnTerminal({ installed = true } = {}) {
  const tty = new TerminalLineDiscipline({ echo: () => {}, interrupt: () => {}, refuse: () => {} });
  const channel = new MessageChannel();
  const input = new WorkerInput(() => channel.port2.postMessage({ kind: 'stdin:ready' }));
  input.attach(tty, (error) => {
    throw error;
  });
  let unwants = 0;
  const reader = makeStdinReader(channel.port1, true, {
    read: (length, wait) => {
      if (wait) throw new Error('in-process: no blocking read');
      return input.read(length, false) as Uint8Array | null;
    },
    unwant: () => {
      unwants++;
      input.unwant();
    },
    close: () => input.close(),
  });
  const proc = { stdin: reader.stdin as unknown, nextTick: (fn: () => void) => queueMicrotask(fn) };
  if (installed) installInputStream(proc, Duplex);
  closers.push(() => {
    channel.port1.close();
    channel.port2.close();
    input.close();
  });
  const stdin = proc.stdin as NodeJS.ReadableStream & Record<symbol, unknown>;
  const type = (keys: string) => tty.write(new TextEncoder().encode(keys), () => {});
  return { stdin, tty, type, unwants: () => unwants };
}

const turn = () => new Promise((resolve) => setTimeout(resolve, 5));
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

  it('an inheriting child that leaves while the stream reads keeps the stream asking', async () => {
    const { stdin, tty, type } = guestOnTerminal();
    const got: string[] = [];
    stdin.on('data', (chunk) => got.push(text(chunk)));
    const leave = (stdin[INHERIT_STDIN] as Inherit)({ data: () => {}, end: () => {} });
    await turn();
    leave();
    await turn();
    type('two\r');
    await turn();
    expect(got).toEqual(['two\n']);
    expect(tty.unread).toBe(0);
  });

  it('a parent that pauses its own stream keeps asking for its inheriting child', async () => {
    const { stdin, type, unwants } = guestOnTerminal();
    stdin.on('data', () => {});
    const child: string[] = [];
    (stdin[INHERIT_STDIN] as Inherit)({ data: (c) => child.push(text(c)), end: () => {} });
    await turn();
    stdin.pause();
    await turn();
    type('yes\r');
    await turn();
    expect(child).toEqual(['yes\n']);
    expect(unwants()).toBe(0); // no withdrawal while the child still reads
  });

  it('an inheriting child that leaves stops the parent asking', async () => {
    const { stdin, tty, type } = guestOnTerminal();
    const got: string[] = [];
    const leave = (stdin[INHERIT_STDIN] as Inherit)({
      data: (c) => got.push(text(c)),
      end: () => {},
    });
    await turn();
    type('one\r');
    await turn();
    expect(got).toEqual(['one\n']);
    await turn();
    leave();
    await turn();
    type('yes\r');
    await turn();
    expect(tty.unread).toBe(4); // Node (async-inherit-kill): the next command reads "yes\n"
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
