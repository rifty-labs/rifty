import { type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NETWORKS, createLink, wallOrigin } from './no-coi-build-server.mjs';

afterEach(() => {
  vi.restoreAllMocks();
});

// No row on a real reading reds what these supplied rows guard: `no-coi-build-browser.test.ts`, `DRIFT_MS`.

/**
 * Node off the CPU for `OFF_MS` as it reads the wall clock at an edge, supplied at the OS boundary:
 * the readings only, both clocks `OFF_MS` on from that read (one edge read in 1000 was ≥1 ms wide on
 * one core, 4.4 ms at most: review-1445 edge-width probe, 2026-12-24).
 */
const OFF_MS = 8;

describe('the wall-clock anchor', () => {
  it('is not read across a time Node was off the CPU', () => {
    const wall = Date.now.bind(Date);
    const monotonic = performance.now.bind(performance);
    let off = 0;
    let reads = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => {
      if (++reads === 2) off = OFF_MS;
      return wall() + off;
    });
    vi.spyOn(performance, 'now').mockImplementation(() => monotonic() + off);
    const supplied = wallOrigin();
    vi.restoreAllMocks();
    // physical: observed 0.01 ms, margin 400× (both reads within 0.01 of the wall, local 2026-12-24)
    expect(Math.abs(supplied - wallOrigin())).toBeLessThan(OFF_MS / 2);
  });
});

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
      // The i-th part follows i gaps, not i + 1; on a paced link, after the link frees it.
      const profile = NETWORKS[network];
      let through = 0;
      for (const [i, [time, bytes]] of sent.entries()) {
        through += bytes;
        const paced = profile === null ? 0 : (through / profile.bytesPerSecond) * 1000;
        // physical: observed 41 ms, margin 120× (fast-4g pacing of 40 KB, local 2026-12-24)
        expect(time - started - i * GAP_MS).toBeLessThan(GAP_MS / 2);
        // physical: ≥ paced less a timer's 1 ms rounding (first part: 16.2 ms, 2.8× a third); stamped before the sleep, ~0
        expect(time - started - i * GAP_MS).toBeGreaterThanOrEqual(paced / 3);
      }
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
