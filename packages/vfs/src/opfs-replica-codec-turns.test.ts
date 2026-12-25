import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { decodeSegment, encodeSegment } from './opfs-replica-codec.ts';
import type { ReplicaRecord } from './opfs-replica-types.ts';

it('encoding a large tree gives the thread up', async () => {
  const work = new Uint8Array(1 << 17);
  let held = 0;
  let longest = 0;
  const records = Array.from({ length: 4000 }, (_, i): ReplicaRecord => {
    const bytes = new Uint8Array(64).fill(i);
    return {
      kind: 'file',
      path: `/node_modules/package-${i % 900}/file-${i}.js`,
      // Each use of a file's bytes holds the thread, as a large file's do.
      get bytes() {
        createHash('sha256').update(work).digest();
        held += 1;
        longest = Math.max(longest, held);
        return bytes;
      },
      atime: 1,
      mtime: 2,
      mode: 420,
    };
  });
  const tick = () => {
    held = 0;
    timer = setImmediate(tick);
  };
  let timer = setImmediate(tick);
  const segment = await encodeSegment(records, ['/node_modules']);
  clearImmediate(timer);
  // Uses between two turns of the event loop: a slower machine has fewer. In one stretch, 4000.
  expect(longest).toBeGreaterThan(0);
  expect(longest).toBeLessThan(2000);
  expect((await decodeSegment(segment.bytes, segment.digest)).map(({ record }) => record)).toEqual(
    records,
  );
});
