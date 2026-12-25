import { describe, expect, it } from 'vitest';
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

describe('port log', () => {
  it('commits nothing for messages before the first one', () => {
    const { log, writer } = pair();
    expect(log.byteLength).toBe(20);
    writer.append(text('x'));
    expect(log.byteLength).toBeGreaterThan(20);
  });

  it('reads in order, whichever way each message was consumed', () => {
    const { writer, reader } = pair();
    for (const value of ['a', 'bcdef', '', 'gh']) writer.append(text(value));
    expect(read(reader)).toBe('a');
    reader.skip(); // its 'message' event
    expect([read(reader), read(reader), read(reader)]).toEqual(['', 'gh', 'none']);
    expect(reader.taken).toBe(4);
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
          reader.skip();
        }
      }
    }
    expect(log.byteLength).toBeLessThanOrEqual(256);
  });

  it('fills to the last byte across its end, and never writes over an unread message', () => {
    const { writer, reader } = pair(64); // 44 bytes of records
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
    const { writer, reader } = pair(64);
    for (const value of ['fits', 'x'.repeat(100), 'after']) writer.append(text(value));
    expect([read(reader), read(reader), read(reader)]).toEqual(['fits', 'gap', 'gap']);
    reader.skip();
    reader.skip();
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
    reader.skip();
    writer.append(new Uint8Array((1 << 26) - 3));
    expect(reader.take()).toBe('gap');
  });

  it('does not consume a message bytes cannot carry; its event does', () => {
    const { writer, reader } = pair();
    writer.append(null);
    writer.append(text('next'));
    expect([read(reader), read(reader)]).toEqual(['opaque', 'opaque']);
    reader.skip();
    expect(read(reader)).toBe('next');
  });

  it('says that the writing port moved on, once what it wrote is consumed', () => {
    const { writer, reader } = pair();
    writer.append(text('mine'));
    writer.end();
    expect([read(reader), read(reader)]).toEqual(['mine', 'gap']);
  });

  it('takes nothing for a reader that left', () => {
    const { log, writer, reader } = pair();
    reader.close();
    writer.append(new Uint8Array(1 << 20));
    expect(log.byteLength).toBe(20);
  });
});
