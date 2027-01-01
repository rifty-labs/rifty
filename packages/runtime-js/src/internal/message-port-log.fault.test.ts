import { describe, expect, it, vi } from 'vitest';
import { PortLogReader, PortLogWriter, createPortLog } from './message-port-log.ts';

const pair = (maxBytes?: number) => {
  const log = createPortLog(maxBytes) as SharedArrayBuffer;
  return { log, writer: new PortLogWriter(log), reader: new PortLogReader(log) };
};
const text = (value: string) => new TextEncoder().encode(value);
const read = (reader: PortLogReader): string => {
  const taken = reader.take();
  return typeof taken === 'string' ? taken : new TextDecoder().decode(taken);
};

/** The 'message' event of the oldest unread message, behind those of what was read synchronously. */
const skip = (reader: PortLogReader): void => {
  while (!reader.delivered());
};

describe('port log', () => {
  it('commits nothing for messages before the first one', () => {
    const { log, writer } = pair();
    expect(log.byteLength).toBe(28);
    writer.append(text('x'));
    expect(log.byteLength).toBeGreaterThan(28);
  });

  it('reads in order, whichever way each message was consumed', () => {
    const { writer, reader } = pair();
    for (const value of ['a', 'bcdef', '', 'gh']) writer.append(text(value));
    expect(read(reader)).toBe('a');
    skip(reader); // its 'message' event
    expect([read(reader), read(reader), read(reader)]).toEqual(['', 'gh', 'none']);
    // The events of the three read ones say so.
    expect([reader.delivered(), reader.delivered()]).toEqual([false, false]);
    writer.append(text('i'));
    expect(reader.delivered()).toBe(true);
    expect(reader.empty).toBe(true);
  });

  it('is written from its start again once everything is consumed', () => {
    const { log, writer, reader } = pair(256);
    for (let i = 0; i < 1000; i++) {
      writer.append(text(`first ${i}`));
      writer.append(text(`second ${i}`));
      expect([read(reader), read(reader)]).toEqual([`first ${i}`, `second ${i}`]);
    }
    expect(log.byteLength).toBeLessThanOrEqual(256);
  });

  it('writes over what was read while something is always unread', () => {
    const { log, writer, reader } = pair(256);
    const unread: (string | null)[] = [];
    const post = (value: string | null) => {
      writer.append(value === null ? null : text(value));
      unread.push(value);
    };
    post('first');
    for (let i = 0; i < 2000; i++) {
      // At most 3 unread, 60 bytes each: they always fit, wherever the ring's end cuts.
      while (unread.length < 1 + (i % 3)) post(i % 7 === 0 ? null : `${i}`.repeat(1 + (i % 13)));
      post(`last ${i}`);
      while (unread.length > 1) {
        const oldest = unread.shift();
        if (oldest !== null && i % 5 !== 0) expect(read(reader)).toBe(oldest);
        else {
          if (oldest === null) expect(read(reader)).toBe('opaque');
          skip(reader);
        }
      }
    }
    expect(log.byteLength).toBeLessThanOrEqual(256);
  });

  it('10 000 messages of 50 KB heard 50 at a time take 3 MB at most (compat process.md)', () => {
    const { log, writer, reader } = pair();
    const body = new Uint8Array(50_000);
    for (let burst = 0; burst < 200; burst++) {
      for (let i = 0; i < 50; i++) writer.append(body);
      for (let i = 0; i < 50; i++) skip(reader);
    }
    expect(log.byteLength).toBeLessThanOrEqual(3e6);
  });

  it('a message in parts is one record, wherever the ring ends', () => {
    const { writer, reader } = pair(72); // 44 bytes of records
    for (let i = 0; i < 60; i++) {
      const parts = ['', 'ab', 'x'.repeat(i % 17), '', 'cde'];
      writer.append(...parts.map(text));
      writer.append(text('+'));
      expect([read(reader), read(reader)]).toEqual([parts.join(''), '+']);
    }
  });

  it('fills to the last byte across its end, and never writes over an unread message', () => {
    const { writer, reader } = pair(72); // 44 bytes of records
    for (const value of ['a'.repeat(20), 'b'.repeat(12)]) writer.append(text(value));
    expect(read(reader)).toBe('a'.repeat(20));
    for (const value of ['c'.repeat(16), 'd', '']) writer.append(text(value)); // 20 + 8, full
    expect([read(reader), read(reader), read(reader), read(reader)]).toEqual([
      'b'.repeat(12),
      'c'.repeat(16),
      'd',
      'gap',
    ]);
  });

  it('keeps the count when full, says so, and records again once consumed', () => {
    const { writer, reader } = pair(72);
    for (const value of ['fits', 'x'.repeat(100), 'after']) writer.append(text(value));
    expect([read(reader), read(reader), read(reader)]).toEqual(['fits', 'gap', 'gap']);
    skip(reader);
    skip(reader);
    expect(read(reader)).toBe('none');
    writer.append(text('again'));
    expect(read(reader)).toBe('again');
  });

  it('holds 64 MiB of unread messages, 4 bytes of each its length, and not one byte more', () => {
    const { writer, reader } = pair();
    const half = new Uint8Array((1 << 25) - 4);
    writer.append(half);
    writer.append(half);
    writer.append(new Uint8Array(0));
    expect((reader.take() as Uint8Array).length).toBe(half.length);
    expect((reader.take() as Uint8Array).length).toBe(half.length);
    expect(reader.take()).toBe('gap');
    skip(reader);
    writer.append(new Uint8Array((1 << 26) - 3));
    expect(reader.take()).toBe('gap');
  });

  it('does not consume a message bytes cannot carry; its event does', () => {
    const { writer, reader } = pair();
    writer.append(null);
    writer.append(text('next'));
    expect([read(reader), read(reader)]).toEqual(['opaque', 'opaque']);
    skip(reader);
    expect(read(reader)).toBe('next');
  });

  it('goes on for a writer and a reader made anew over it', () => {
    const { log, writer, reader } = pair(256);
    for (const value of ['a', 'b', 'c']) writer.append(text(value));
    expect(read(reader)).toBe('a');
    const [moved, there] = [new PortLogWriter(log), new PortLogReader(log)];
    moved.append(text('d'));
    expect([there.delivered(), there.delivered()]).toEqual([false, true]); // 'a' again, 'b'
    expect([read(there), read(there), read(there)]).toEqual(['c', 'd', 'none']);
  });

  it('does not show a message its port refused, nor any after it', () => {
    const { writer, reader } = pair();
    writer.append(text('sent'));
    writer.append(text('refused'));
    writer.undo();
    writer.append(text('after'));
    expect([read(reader), read(reader)]).toEqual(['sent', 'gap']);
    expect([reader.delivered(), reader.delivered(), read(reader)]).toEqual([false, true, 'gap']);
  });

  it('counts the event of a refused message that was read already: the next one still comes', () => {
    const { writer, reader } = pair();
    writer.append(text('refused'));
    expect(read(reader)).toBe('refused');
    writer.undo();
    writer.append(text('after'));
    expect(read(reader)).toBe('gap');
    expect([reader.delivered(), read(reader)]).toEqual([true, 'gap']);
  });

  it('counts it so too when the reader is taking it as the port refuses it', () => {
    const { writer, reader } = pair();
    writer.append(text('mine'));
    writer.append(text('refused'));
    expect(read(reader)).toBe('mine');
    const { add } = Atomics;
    vi.spyOn(Atomics, 'add').mockImplementationOnce((...args) => {
      writer.undo(); // between the reader's look at the count and its own word
      return add(...args);
    });
    expect(read(reader)).toBe('refused');
    vi.restoreAllMocks();
    writer.append(text('after'));
    expect([reader.delivered(), reader.delivered(), reader.delivered()]).toEqual([
      false,
      true,
      true,
    ]);
    expect(read(reader)).toBe('gap');
  });

  it('says that the writing port went out of sight, once what it wrote is consumed', () => {
    const { writer, reader } = pair();
    writer.append(text('mine'));
    writer.end();
    expect([read(reader), read(reader)]).toEqual(['mine', 'gap']);
  });

  it('is none where nothing is left to reserve, and the next pairs do not ask', async () => {
    vi.resetModules();
    const { createPortLog } = await import('./message-port-log.ts');
    expect(createPortLog()).not.toBeNull();
    expect(createPortLog(Number.MAX_SAFE_INTEGER)).toBeNull();
    for (let i = 0; i < 1000; i++) expect(createPortLog()).toBeNull();
    expect(createPortLog()).not.toBeNull();
  });

  it('takes nothing for a reader that left', () => {
    const { log, writer, reader } = pair();
    reader.close();
    writer.append(new Uint8Array(1 << 20));
    expect(log.byteLength).toBe(28);
  });
});
