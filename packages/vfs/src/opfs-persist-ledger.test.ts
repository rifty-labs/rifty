/**
 * `PersistLedger`: what a failed replica batch lost, healed by later state. The carry of ADR-0682 §4 is a
 * mark on an entry that its heal ends; a landing that deletes many roots heals what is
 * under them in one pass over the ledger.
 */
import { expect, it } from 'vitest';
import { PersistLedger } from './opfs-persist-ledger.ts';

const lost = new Error('QuotaExceededError');

it('a carried entry stays carried until a heal; a later provisional failure of the path neither keeps nor makes the mark', () => {
  const ledger = new PersistLedger();
  ledger.recordBatch([{ paths: ['/f'], op: 'write', sequence: 1 }], lost, 1);
  expect(ledger.carried()).toEqual([{ paths: ['/f'], op: 'write', sequence: 1 }]);
  // A later op of the path times out behind the commit that saves the loss.
  ledger.record('/f', 'write', lost, 3, true);
  expect(ledger.carried()).toEqual([{ paths: ['/f'], op: 'write', sequence: 3 }]);
  ledger.heal('/f', 2);
  expect(ledger.failures.has('/f')).toBe(true);
  expect(ledger.carried()).toEqual([]);
  ledger.record('/g', 'write', lost, 4, true);
  expect(ledger.carried()).toEqual([]);
});

it('a landing that deletes roots heals every entry at or under each, and no other', () => {
  const ledger = new PersistLedger();
  for (const path of ['/a', '/a/x', '/a/x/y', '/ab', '/b/c', '/d'])
    ledger.record(path, 'write', lost, 1);
  const del = (path: string) => ({ kind: 'delete', path });
  ledger.healLanded([del('/a'), del('/b'), { kind: 'file', path: '/e' }], 2);
  expect([...ledger.failures.keys()]).toEqual(['/ab', '/d']);
  ledger.clearUnder('/', 2);
  expect(ledger.failures.size).toBe(0);
});

it('20 000 deleted roots heal in one pass: well under a second', () => {
  const ledger = new PersistLedger();
  const roots = new Set<string>();
  for (let i = 0; i < 20_000; i++) {
    roots.add(`/r${i}`);
    ledger.record(`/r${i}/f`, 'write', lost, 1);
  }
  const start = performance.now();
  ledger.healLanded(
    [...roots].map((path) => ({ kind: 'delete', path })),
    2,
  );
  // physical: observed 20.5 ms max, margin 48× (linux-x64 WSL2, 30 runs at load average 5–9, 2026-12-26); a pass per root: 2.7–19.7 s
  expect(performance.now() - start).toBeLessThan(1000);
  expect(ledger.failures.size).toBe(0);
});

// ADR-0358 correction 2026-12-29: a reader tells a write past its report time from a refused one.
it('marks a provisional failure unsettled until the real one, and hands it to a full-ledger question', () => {
  const ledger = new PersistLedger();
  const seen = () => {
    const said: [string, boolean][] = [];
    ledger.report().anyFailure?.((path, failure) => {
      said.push([path, failure?.unsettled === true]);
      return false;
    });
    return said;
  };
  ledger.record('/slow', 'write', lost, 1, true);
  ledger.record('/refused', 'write', lost, 2);
  expect(seen()).toEqual([
    ['/slow', true],
    ['/refused', false],
  ]);
  ledger.record('/slow', 'write', lost, 1);
  expect(seen()).toEqual([
    ['/slow', false],
    ['/refused', false],
  ]);
});

it('a refused removal shows through a newer write of its path that only waits, and outlives its landing', () => {
  const ledger = new PersistLedger();
  const refusedOnly = () =>
    ledger.report().anyFailure?.((_path, failure) => failure?.unsettled !== true);
  ledger.record('/dir', 'mkdir', lost, 2, true);
  expect(refusedOnly()).toBe(false);
  ledger.record('/dir', 'rm', lost, 1);
  expect(refusedOnly()).toBe(true);
  // The directory is made again; what the refused removal left under it is still on the disk.
  ledger.heal('/dir', 2, true);
  expect(refusedOnly()).toBe(true);
  // An older write of a file says nothing of the newer one that still waits.
  ledger.record('/f', 'write', lost, 4, true);
  ledger.record('/f', 'write', lost, 3);
  expect(ledger.failures.get('/f')?.failure.unsettled).toBe(true);
});

it('a refused removal stands when the path is made again after it and that write only waits', () => {
  const ledger = new PersistLedger();
  const refusedOnly = () =>
    ledger.report().anyFailure?.((_path, failure) => failure?.unsettled !== true);
  ledger.record('/dir', 'rm', lost, 1);
  ledger.record('/dir', 'mkdir', lost, 2, true);
  expect(refusedOnly()).toBe(true);
  ledger.record('/dir', 'mkdir', lost, 2, true);
  ledger.heal('/dir', 2, true);
  expect(refusedOnly()).toBe(true);
  // A newer removal takes the subtree with it: until it answers it only waits.
  ledger.record('/dir', 'rm', lost, 3, true);
  expect(refusedOnly()).toBe(false);
  // The subtree is gone from the disk: nothing stands.
  ledger.clearUnder('/dir', 3);
  expect(ledger.failures.size).toBe(0);
});
