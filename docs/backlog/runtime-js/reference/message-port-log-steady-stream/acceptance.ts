// The acceptance of `docs/backlog/runtime-js/message-port-log-steady-stream.md`: row 1 red on main (67 108 892 B
// committed). Goes beside `message-port-log.ts` as a row of `message-port-log.fault.test.ts` once fixed.
// Run: copy to packages/runtime-js/src/internal/acceptance.test.ts, import from './message-port-log.ts', `npx vitest run <file>`.
import { describe, expect, it } from 'vitest';
import {
  PortLogReader,
  PortLogWriter,
  createPortLog,
} from '../../../../../packages/runtime-js/src/internal/message-port-log.ts';

// As `message-port-sync.ts` drives it: append before the post, `delivered()` per `'message'` event.
const stream = (window: number, count: number, size: number) => {
  const log = createPortLog() as SharedArrayBuffer;
  const [writer, reader] = [new PortLogWriter(log), new PortLogReader(log)];
  let unread = 0;
  for (let i = 0; i < count; i++) {
    writer.append(new Uint8Array(size).fill(i & 0xff));
    if (++unread < window) continue;
    // Every other one read synchronously first, its bytes those of the oldest unread.
    if (i % 2 === 0) {
      expect((reader.take() as Uint8Array)[size - 1]).toBe((i - unread + 1) & 0xff);
      expect(reader.delivered()).toBe(false);
    } else expect(reader.delivered()).toBe(true);
    unread--;
  }
  return log.byteLength;
};

describe('port log under a steady stream', () => {
  it('commits what is unread, not the 64 MiB a direction', () => {
    const MB = 1e6;
    // 150 MB in all; 100 KB unread at most, 400 KB with 8 on their way.
    expect(stream(2, 3000, 50_000)).toBeLessThan(1 * MB);
    expect(stream(8, 3000, 50_000)).toBeLessThan(2 * MB);
    expect(stream(2, 20_000, 5_000)).toBeLessThan(0.2 * MB);
  });

  // What the WRAP fix (wrap-fix.patch) breaks: main reads all 401.
  it('a backlog after the stream is read synchronously', () => {
    const log = createPortLog() as SharedArrayBuffer;
    const [writer, reader] = [new PortLogWriter(log), new PortLogReader(log)];
    const body = new Uint8Array(50_000);
    for (let i = 0; i < 100; i++) {
      writer.append(body);
      if (i > 0) reader.delivered();
    }
    for (let i = 0; i < 400; i++) writer.append(body); // the listener stalls: 20 MB unread
    let read = 0;
    while (reader.take() instanceof Uint8Array) read++;
    expect(read).toBe(401);
  });
});
