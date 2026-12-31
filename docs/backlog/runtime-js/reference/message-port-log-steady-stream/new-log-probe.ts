// An unverified idea for `message-port-log-steady-stream`: the unmodified writer goes on in a new log at a
// message's number while the old one still holds unread ones; the reader changes over once the old one is empty.
// One thread: how a reader in another thread gets the new buffer is not modelled.
// Run: node --experimental-transform-types --no-warnings <this file>
import {
  PortLogReader,
  PortLogWriter,
  createPortLog,
} from '../../../../../packages/runtime-js/src/internal/message-port-log.ts';

const LIMIT = 512 * 1024;

const newLog = () => {
  const buffer = createPortLog() as SharedArrayBuffer;
  return { buffer, writer: new PortLogWriter(buffer), reader: new PortLogReader(buffer) };
};

class Logs {
  #logs = [newLog()];
  /** Bytes committed at most, in all the logs not yet read to their end. */
  peak = 0;

  append(bytes: Uint8Array, unreadBytes: number): void {
    let last = this.#logs.at(-1) as ReturnType<typeof newLog>;
    if (last.buffer.byteLength > LIMIT && last.buffer.byteLength > 4 * unreadBytes) {
      last = newLog();
      this.#logs.push(last);
    }
    last.writer.append(bytes);
    const committed = this.#logs.reduce((sum, log) => sum + log.buffer.byteLength, 0);
    this.peak = Math.max(this.peak, committed);
  }

  take() {
    for (;;) {
      const taken = this.#logs[0]?.reader.take();
      if (taken !== 'none' || this.#logs.length === 1) return taken;
      this.#logs.shift();
    }
  }
}

for (const [window, count, size] of [
  [2, 3000, 50_000],
  [8, 3000, 50_000],
  [2, 20_000, 5_000],
] as const) {
  const logs = new Logs();
  let unread = 0;
  let next = 0;
  let wrong = 0;
  for (let i = 0; i < count; i++) {
    logs.append(new Uint8Array(size).fill(i & 0xff), unread * size);
    if (++unread < window) continue;
    const taken = logs.take();
    if (!(taken instanceof Uint8Array) || taken[size - 1] !== (next++ & 0xff)) wrong++;
    unread--;
  }
  const peak = (logs.peak / 2 ** 20).toFixed(2);
  console.log(`window ${window}, ${count} x ${size} B: peak ${peak} MiB, wrong ${wrong}`);
}

const logs = new Logs();
const body = new Uint8Array(50_000);
let unread = 0;
for (let i = 0; i < 100; i++) {
  logs.append(body, unread * body.length);
  if (i > 0) logs.take();
  else unread++;
}
for (let i = 0; i < 400; i++) logs.append(body, unread++ * body.length);
let read = 0;
while (logs.take() instanceof Uint8Array) read++;
console.log(`stalled listener: ${read} of ${unread} read synchronously`);
