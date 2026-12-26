import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { decodeSegment, encodeSegment } from './opfs-replica-codec.ts';
import type { ReplicaRecord } from './opfs-replica-types.ts';

it('encoding a large tree gives the thread up', async () => {
  const work = new Uint8Array(1 << 15);
  let held = 0;
  let longest = 0;
  const files = Array.from({ length: 4000 }, (_, i) => ({
    kind: 'file' as const,
    path: `/node_modules/package-${i % 900}/file-${i}.js`,
    bytes: new Uint8Array(64).fill(i),
    atime: 1,
    mtime: 2,
    mode: 420,
  }));
  const records = files.map(
    (file): ReplicaRecord => ({
      ...file,
      // Each use of a file's bytes holds the thread, as a large file's do.
      get bytes() {
        createHash('sha256').update(work).digest();
        held += 1;
        longest = Math.max(longest, held);
        return file.bytes;
      },
    }),
  );
  const tick = () => {
    held = 0;
    timer = setImmediate(tick);
  };
  let timer = setImmediate(tick);
  const segment = await encodeSegment(records, ['/node_modules']);
  clearImmediate(timer);
  // Uses between two turns of the event loop: 1536, three for each of the 512 files digested at
  // once. With one of the encoder's turns gone, 3072 or more.
  expect(longest).toBeGreaterThan(0);
  expect(longest).toBeLessThan(2000);
  expect((await decodeSegment(segment.bytes, segment.digest)).map(({ record }) => record)).toEqual(
    files,
  );
});
