import { WorkerInput } from '@riftydev/kernel/internal';
import { afterEach, describe, expect, it } from 'vitest';
import { makeStdinReader } from './process-stdin-reader.ts';
import { STDIN_FD, type StdinFdSource } from './stdio-fd-source.ts';

// Backlog terminal/stdin-read-demand: the reader shows demand on its real kernel input only while
// it reads (Node: libuv reads a tty fd only between readStart and readStop). The far side of the
// owner (the terminal discipline, above this layer) is the boundary: `terminal` stands in for it.

interface PendingRead {
  readonly length: number;
  readonly signal: AbortSignal;
  readonly resolve: (bytes: Uint8Array | null) => void;
}

const closers: Array<() => void> = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

function guestOnTerminal() {
  const reads: PendingRead[] = [];
  const terminal = {
    read(signal: AbortSignal, length: number): Promise<Uint8Array | null> {
      return new Promise((resolve) => {
        const read: PendingRead = {
          length,
          signal,
          resolve: (bytes) => {
            const at = reads.indexOf(read);
            if (at >= 0) reads.splice(at, 1);
            resolve(bytes);
          },
        };
        reads.push(read);
        signal.addEventListener('abort', () => read.resolve(null), { once: true });
      });
    },
  };
  const channel = new MessageChannel();
  const input = new WorkerInput(() => channel.port2.postMessage({ kind: 'stdin:ready' }));
  input.attach(terminal, (error) => {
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
  closers.push(() => {
    channel.port1.close();
    channel.port2.close();
    input.close();
  });
  return { stdin: reader.stdin, reads, live: () => reads, input };
}

const turn = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('process.stdin read demand on a terminal', () => {
  it('a process that never touches stdin never reads the terminal', async () => {
    const { reads } = guestOnTerminal();
    await turn();
    expect(reads).toEqual([]);
  });

  it('a flowing stream asks; pause() withdraws the read; resume() asks again', async () => {
    const { stdin, live } = guestOnTerminal();
    const got: string[] = [];
    stdin.on('data', (chunk) => got.push(Buffer.from(chunk as Uint8Array).toString()));
    await turn();
    expect(live()).toHaveLength(1);
    live()[0]?.resolve(new TextEncoder().encode('one\n'));
    await turn();
    expect(got).toEqual(['one\n']);
    expect(live()).toHaveLength(1);
    stdin.pause();
    await turn();
    expect(live()).toEqual([]);
    stdin.resume();
    await turn();
    expect(live()).toHaveLength(1);
  });

  it('fs.read(0) asks for its length only until it completes', async () => {
    const { stdin, live } = guestOnTerminal();
    const fd = (stdin as unknown as { [STDIN_FD]: StdinFdSource })[STDIN_FD];
    const done = new Promise<Uint8Array | undefined>((resolve, reject) =>
      fd.read(3, (error, bytes) => (error ? reject(error) : resolve(bytes))),
    );
    await turn();
    expect(live().map((read) => read.length)).toEqual([3]);
    live()[0]?.resolve(new TextEncoder().encode('abc'));
    expect(Buffer.from((await done) ?? new Uint8Array()).toString()).toBe('abc');
    await turn();
    expect(live()).toEqual([]);
  });
});
