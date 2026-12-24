import { Buffer } from '@riftydev/io';
import { describe, expect, it } from 'vitest';
import { WORKER_INPUT_CAPACITY, WorkerInput } from './worker-stdin.ts';

describe('physical worker input ownership', () => {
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
  it("a writer's Buffer is the writer's again once done runs: the queued bytes are a copy", async () => {
    // `buf.slice` is a view (Node); a Buffer chunk reaches here as written (`child.stdin.write(buf)`).
    const input = new WorkerInput(() => {});
    const chunk = Buffer.from('abc');
    input.write(chunk, () => chunk.fill(0x7a));
    expect(Buffer.from(await input.read(3, true)).toString()).toBe('abc');
  });
  it('a read that keeps answers as the next one, which still finds the bytes', async () => {
    const input = new WorkerInput(() => {});
    const kept = input.read(8, true, true);
    input.write(Buffer.from('abc'), () => {});
    expect(Buffer.from(await kept).toString()).toBe('abc');
    expect(await input.read(1, false, true)).toEqual(new Uint8Array([97]));
    expect(Buffer.from((await input.read(8, false))!).toString()).toBe('abc');
    input.end();
    expect(await input.read(8, false, true)).toEqual(new Uint8Array());
  });
  // A `node:wasi` poll of a shared fd 0: the bytes it found are the next process's.
  it.each(['close', 'detach'] as const)(
    'bytes nobody took go back to the source at %s, in order',
    async (end) => {
      const all = Uint8Array.from({ length: WORKER_INPUT_CAPACITY + 5 }, (_, i) => i % 251);
      let held = all;
      const source = {
        read: async () => {
          const bytes = held;
          held = new Uint8Array();
          return bytes;
        },
        giveBack: (bytes: Uint8Array) => {
          held = Uint8Array.from([...bytes, ...held]);
        },
      };
      const input = new WorkerInput(() => {});
      const detach = input.attach(source, () => {});
      expect((await input.read(4, true, true))!.length).toBe(4);
      expect(await input.read(2, false)).toEqual(all.slice(0, 2));
      if (end === 'detach') detach();
      input.close();
      expect(Buffer.from(held).equals(Buffer.from(all.slice(2)))).toBe(true);
    },
  );
  it('bytes given back are read first, before a partly read chunk', async () => {
    const input = new WorkerInput(() => {});
    input.write(Buffer.from('abcd'), () => {});
    expect(Buffer.from((await input.read(1, false))!).toString()).toBe('a');
    input.giveBack(Buffer.from('XY'));
    expect(Buffer.from((await input.read(8, false))!).toString()).toBe('XY');
    expect(Buffer.from((await input.read(8, false))!).toString()).toBe('bcd');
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
