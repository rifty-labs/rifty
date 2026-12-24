import { type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createLink } from './no-coi-build-server.mjs';

/**
 * Node off the CPU for `GAP_MS` after each hand-off to the socket, supplied at the OS boundary: the
 * clock reading only (the gap CI run 51596725663 met, 1.3 ms on 2 cores here). Over twice the
 * longest a part takes to be paced here (40 KB at fast-4g: ~40 ms).
 */
const GAP_MS = 10_000;

describe('a part is stamped sent when it is handed to the socket', () => {
  it.each(['localhost', 'fast-4g'])('%s', async (network) => {
    let gap = 0;
    const clock = () => performance.now() + gap;
    const body = Buffer.alloc(40_000, 1);
    const sent: [number, number][] = [];
    let started = 0;
    const server = createServer((_, real: ServerResponse) => {
      const handed = {
        write(chunk: Buffer) {
          real.write(chunk);
          gap += GAP_MS;
        },
        end(last?: Buffer) {
          real.end(last);
          if (last !== undefined) gap += GAP_MS;
        },
      };
      started = clock();
      void createLink(network, clock)(handed, body, sent);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const received = await (await fetch(`http://127.0.0.1:${port}/`)).arrayBuffer();
      expect(received.byteLength).toBe(body.length);
      expect(sent.reduce((sum, [, bytes]) => sum + bytes, 0)).toBe(body.length);
      // The i-th part follows i gaps, not i + 1.
      for (const [i, [time]] of sent.entries()) {
        // physical: observed 41 ms, margin 120× (fast-4g pacing of 40 KB, local 2026-12-24)
        expect(time - started - i * GAP_MS).toBeLessThan(GAP_MS / 2);
      }
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
