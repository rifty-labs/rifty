import { Buffer, type StdinState } from '@riftydev/io';
import { describe, expect, it } from 'vitest';
import { WORKER_INPUT_CAPACITY, WorkerInput, type WorkerInputSource } from './worker-stdin.ts';

describe('physical worker input ownership', () => {
  it('joins whole writes without allocating a view per chunk', () => {
    let views = 0;
    class Fragment extends Uint8Array {
      override subarray(start?: number, end?: number) {
        views++;
        return super.subarray(start, end);
      }
    }
    const input = new WorkerInput(() => {});
    const sent = Uint8Array.from({ length: 4096 }, (_, i) => i % 251);
    for (const byte of sent) input.write(Fragment.of(byte), () => {});
    expect(input.read(sent.length, false)).toEqual(sent);
    expect(views).toBe(0);
  });

  it('drains tiny writes without reindexing the unread tail on every read', () => {
    const input = new WorkerInput(() => {});
    const sent = Uint8Array.from({ length: 4096 }, (_, i) => i % 251);
    for (const byte of sent) input.write(Uint8Array.of(byte), () => {});
    const got = new Uint8Array(sent.length);
    // Count logical suffix moves by the real array operations, independent of engine timings.
    let moved = 0;
    const { shift, splice, slice } = Array.prototype;
    const count = {
      apply(
        method: typeof shift | typeof splice | typeof slice,
        queue: unknown[],
        args: unknown[],
      ) {
        const result = Reflect.apply(method, queue, args);
        moved += method === slice ? result.length : queue.length;
        return result;
      },
    };
    try {
      Array.prototype.shift = new Proxy<typeof shift>(shift, count);
      Array.prototype.splice = new Proxy<typeof splice>(splice, count);
      Array.prototype.slice = new Proxy<typeof slice>(slice, count);
      for (let i = 0; i < got.length; ) {
        const length = i % 3 === 0 ? 1 : 2;
        got.set(input.read(length, false) as Uint8Array, i);
        i += length;
      }
    } finally {
      Array.prototype.shift = shift;
      Array.prototype.splice = splice;
      Array.prototype.slice = slice;
    }
    expect(got).toEqual(sent);
    expect(moved).toBeLessThanOrEqual(sent.length);
  });

  it('keeps a large write pending until bounded input is consumed, then preserves EOF', async () => {
    const input = new WorkerInput(() => {});
    const bytes = Uint8Array.from({ length: WORKER_INPUT_CAPACITY + 3 }, (_, i) => i % 251);
    let written = false;
    input.write(bytes, () => {
      written = true;
    });
    expect(written).toBe(false);
    const prefix = await input.read(3, true);
    expect(prefix).toEqual(bytes.slice(0, 3));
    expect(written).toBe(true);
    input.end();
    const chunks: number[] = [...prefix!];
    for (;;) {
      const chunk = await input.read(WORKER_INPUT_CAPACITY, true);
      if (!chunk?.length) break;
      chunks.push(...chunk);
    }
    expect(Uint8Array.from(chunks)).toEqual(bytes);
    expect(await input.read(1, true)).toEqual(new Uint8Array());
  });
  it('readiness is not a second byte owner and an awaited read sees the next write', async () => {
    let signals = 0;
    const input = new WorkerInput(() => {
      signals++;
    });
    expect(input.read(2, false)).toBe(null);
    const read = input.read(2, true);
    input.write(new Uint8Array([1, 2, 3]), () => {});
    expect(await read).toEqual(new Uint8Array([1, 2]));
    expect(await input.read(2, false)).toEqual(new Uint8Array([3]));
    expect(input.read(1, false)).toBe(null);
    expect(signals).toBe(1);
  });
  it('one read takes every write that is there, up to its length; the end comes alone', () => {
    const input = new WorkerInput(() => {});
    // The last write finds the pipe full and waits for a read, as its stream does.
    const sent = Uint8Array.from({ length: WORKER_INPUT_CAPACITY + 5 }, (_, i) => i % 251);
    for (let at = 0; at < sent.length; at += 7) {
      input.write(new Uint8Array(), () => {});
      input.write(sent.subarray(at, at + 7), () => {});
    }
    expect(input.read(3, false)).toEqual(sent.slice(0, 3));
    expect(input.read(10, false)).toEqual(sent.slice(3, 13));
    expect(input.read(WORKER_INPUT_CAPACITY, false)).toEqual(sent.slice(13));
    input.write(Uint8Array.of(1), () => {});
    input.write(Uint8Array.of(2), () => {});
    input.end();
    expect(input.read(9, false)).toEqual(Uint8Array.of(1, 2));
    expect(input.read(9, false)).toEqual(new Uint8Array());
  });
  it('a read under way is answered by the first write, not held for the next', async () => {
    const input = new WorkerInput(() => {});
    const read = input.read(9, true);
    input.write(Uint8Array.of(1), () => {});
    input.write(Uint8Array.of(2), () => {});
    expect(await read).toEqual(Uint8Array.of(1));
    expect(input.read(9, false)).toEqual(Uint8Array.of(2));
  });
  it("a writer's Buffer is the writer's again once done runs: the queued bytes are a copy", async () => {
    // `buf.slice` is a view (Node); a Buffer chunk reaches here as written (`child.stdin.write(buf)`).
    const input = new WorkerInput(() => {});
    const chunk = Buffer.from('abc');
    input.write(chunk, () => chunk.fill(0x7a));
    expect(Buffer.from(await input.read(3, true)).toString()).toBe('abc');
  });
  it('peer close settles both kinds of pending operation loudly', async () => {
    const reading = new WorkerInput(() => {});
    const read = reading.read(1, true);
    const rejection = expect(read).rejects.toMatchObject({ code: 'EBADF' });
    reading.close();
    await rejection;
    const writing = new WorkerInput(() => {});
    let error: unknown;
    writing.write(new Uint8Array(WORKER_INPUT_CAPACITY + 1), (e) => {
      error = e;
    });
    writing.close();
    expect(error).toMatchObject({ code: 'EPIPE' });
    expect(() => writing.read(1, false)).toThrow(/EBADF/);
  });
  it('a source that returns more than a read asked fills the pipe only to its bound (ADR-0542)', async () => {
    // A `< file` / pipe source answers a 1-byte read with all it has; the pipe copies at most its bound.
    const sizes: number[] = [];
    class Counted extends Uint8Array {
      constructor(arg: number | ArrayBuffer, offset?: number, length?: number) {
        super(arg as ArrayBuffer, offset, length);
        if (typeof arg === 'number') sizes.push(arg);
      }
    }
    class Whole extends Uint8Array {
      static get [Symbol.species]() {
        return Counted;
      }
    }
    const whole = Whole.from({ length: 2 * WORKER_INPUT_CAPACITY + 5 }, (_, i) => i % 251);
    let reads = 0;
    const input = new WorkerInput(() => {});
    input.attach(
      {
        read: async () => (reads++ === 0 ? whole : null),
      },
      (error) => {
        throw error;
      },
    );
    const got: number[] = [...((await input.read(1, true)) as Uint8Array)];
    for (;;) {
      const chunk = (await input.read(WORKER_INPUT_CAPACITY, true)) as Uint8Array;
      if (!chunk.length) break;
      got.push(...chunk);
    }
    expect(Uint8Array.from(got)).toEqual(Uint8Array.from(whole));
    expect(Math.max(...sizes)).toBeLessThanOrEqual(WORKER_INPUT_CAPACITY);
  });
  it('a source that rejects a withdrawn read does not fail the input; the next demand reads again', async () => {
    let reads = 0;
    const failures: unknown[] = [];
    const input = new WorkerInput(() => {});
    input.attach(
      {
        read(signal) {
          reads++;
          return new Promise((_, reject) =>
            signal.addEventListener('abort', () => reject(new DOMException('gone', 'AbortError')), {
              once: true,
            }),
          );
        },
      },
      (error) => failures.push(error),
    );
    expect(input.read(4, false)).toBe(null);
    input.unwant();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(failures).toEqual([]);
    expect(input.read(4, false)).toBe(null);
    expect(reads).toBe(2);
  });
  it('a source that answers an empty chunk is asked again', async () => {
    const answers = [new Uint8Array(), Uint8Array.of(0x78)];
    const input = new WorkerInput(() => {});
    input.attach({ read: async () => answers.shift() ?? null }, (error) => {
      throw error;
    });
    expect(await input.read(4, true)).toEqual(Uint8Array.of(0x78));
  });
  describe('an attached source', () => {
    const turn = () => new Promise((resolve) => setTimeout(resolve, 0));
    /** A source whose reads stay open until the test answers them. */
    function heldSource() {
      const reads: { signal: AbortSignal; answer(bytes: Uint8Array | null): void }[] = [];
      return {
        reads,
        read: (signal: AbortSignal) =>
          new Promise<Uint8Array | null>((answer) => reads.push({ signal, answer })),
      };
    }

    it('an old detach leaves a later attachment attached', async () => {
      const input = new WorkerInput(() => {});
      const first = heldSource();
      const detachFirst = input.attach(first, () => {});
      detachFirst();
      const second = heldSource();
      input.attach(second, () => {});
      detachFirst();
      const read = input.read(4, true);
      await turn();
      second.reads.at(-1)?.answer(Uint8Array.of(0x79));
      expect(await read).toEqual(Uint8Array.of(0x79));
    });

    it('each answer is a read of its own, asked for once the one before is read (a tty: a line)', async () => {
      const lines = ['one\n', 'two\n'].map((line) => new TextEncoder().encode(line));
      const answers = [...lines];
      const input = new WorkerInput(() => {});
      input.attach({ read: async () => answers.shift() ?? null }, () => {});
      expect(input.read(64, false)).toBe(null);
      await turn();
      await turn();
      expect(input.read(64, false)).toEqual(lines[0]);
      expect(await input.read(64, true)).toEqual(lines[1]);
    });

    it('close withdraws the read in flight and nothing reaches the closed input', async () => {
      let notified = 0;
      const input = new WorkerInput(() => notified++);
      const source = heldSource();
      input.attach(source, () => {});
      expect(input.read(4, false)).toBe(null);
      input.close();
      expect(source.reads[0]?.signal.aborted).toBe(true);
      source.reads[0]?.answer(Uint8Array.of(0x61)); // released before the abort reached it
      await turn();
      expect(notified).toBe(0);
    });

    it('a failed source fails once and is read no more', async () => {
      const failures: unknown[] = [];
      let reads = 0;
      const input = new WorkerInput(() => {});
      input.attach(
        {
          read: async () => {
            reads++;
            throw new Error('terminal gone');
          },
        },
        (error) => failures.push(error),
      );
      expect(input.read(4, false)).toBe(null);
      await turn();
      expect(input.read(4, false)).toBe(null);
      await turn();
      expect(failures).toHaveLength(1);
      expect(reads).toBe(1);
    });

    it("a source's synchronous throw reaches its fail, never the reader", async () => {
      const failures: unknown[] = [];
      const input = new WorkerInput(() => {});
      input.attach(
        {
          read: () => {
            throw new Error('terminal gone');
          },
        },
        (error) => failures.push(error),
      );
      expect(input.read(4, false)).toBe(null);
      await turn();
      expect(failures).toHaveLength(1);
    });
  });
});

describe('ready: what a poll finds, taking nothing', () => {
  it('a pipe: nothing, data, data whose writer left, the end', async () => {
    const input = new WorkerInput(() => {});
    expect(input.ready()).toBe('none');
    input.write(Buffer.from('ab'), () => {});
    expect(input.ready()).toBe('data');
    input.end();
    expect(input.ready()).toBe('last');
    expect(Buffer.from((await input.read(8, false))!).toString()).toBe('ab');
    expect(input.ready()).toBe('end');
    input.close();
    expect(() => input.ready()).toThrow('EBADF');
  });
  it('a source answers for itself, unread; one that cannot is loud', () => {
    const input = new WorkerInput(() => {});
    let state: StdinState = 'none';
    let reads = 0;
    const read = () => {
      reads++;
      return new Promise<null>(() => {});
    };
    const detach = input.attach({ read, ready: () => state }, () => {});
    for (state of ['none', 'data', 'end', 'file'] as const) expect(input.ready()).toBe(state);
    expect(reads).toBe(0);
    detach();
    input.attach({ read }, () => {});
    expect(() => input.ready()).toThrow('worker stdin poll');
  });
  it('a `^D` this process already took is a read that answers', async () => {
    const input = new WorkerInput(() => {});
    input.attach({ read: async () => null, ready: () => 'none' }, () => {});
    input.read(8, false);
    await Promise.resolve();
    expect(input.ready()).toBe('data');
  });
  it('the bytes tell whether they are of a file, whatever a poll of their source does', async () => {
    const states: [NonNullable<WorkerInputSource['ready']> | undefined, boolean][] = [
      [() => 'file', true],
      [() => 'data', false],
      [undefined, false],
      [() => new Promise(() => {}), false],
      [() => Promise.reject(new Error('gone')), false],
      [
        () => {
          throw new Error('gone');
        },
        false,
      ],
      // Another source: another answer.
      [() => 'file', true],
    ];
    const input = new WorkerInput(() => {});
    for (const [ready, file] of states) {
      const detach = input.attach({ read: async () => new Uint8Array(1), ready }, () => {});
      expect(input.read(1, false)).toBe(null);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(input.read(1, false)).toHaveLength(1);
      expect(input.file()).toBe(file);
      detach();
    }
  });
});
