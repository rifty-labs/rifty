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

function guestOnTerminal() {
  const tty = new TerminalLineDiscipline({ echo: () => {}, interrupt: () => {}, refuse: () => {} });
  const channel = new MessageChannel();
  const input = new WorkerInput(() => channel.port2.postMessage({ kind: 'stdin:ready' }));
  input.attach(tty, (error) => {
    throw error;
  });
  const reader = makeStdinReader(channel.port1, true, {
    read: (length, wait) => {
      if (wait) throw new Error('in-process: no blocking read');
      return input.read(length, false) as Uint8Array | null;
    },
    unwant: () => input.unwant(),
    close: () => input.close(),
  });
  const proc = { stdin: reader.stdin as unknown, nextTick: (fn: () => void) => queueMicrotask(fn) };
  installInputStream(proc, Duplex);
  closers.push(() => {
    channel.port1.close();
    channel.port2.close();
    input.close();
  });
  const stdin = proc.stdin as NodeJS.ReadableStream & Record<symbol, unknown>;
  const type = (keys: string) => tty.write(new TextEncoder().encode(keys), () => {});
  return { stdin, tty, type };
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
