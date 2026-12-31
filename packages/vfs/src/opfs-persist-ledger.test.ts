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

it('the report tells a new attempt at a path from the one it told before', () => {
  const ledger = new PersistLedger();
  const attempts = () => {
    const told = new Map<string, number | undefined>();
    ledger.report().anyFailure?.((path, _failure, attempt) => {
      told.set(path, attempt);
      return false;
    });
    return told;
  };
  ledger.record('/slow', 'write', lost, 1, true);
  ledger.record('/left', 'write', lost, 2);
  const first = attempts();
  expect(first.get('/left')).toBeTypeOf('number');
  // The same op, past its time before, is refused now.
  ledger.record('/slow', 'write', lost, 1);
  const second = attempts();
  expect(second.get('/slow')).not.toBe(first.get('/slow'));
  expect(second.get('/left')).toBe(first.get('/left'));
  // An older op of a path whose newer one waits.
  ledger.record('/left', 'write', lost, 1);
  expect(attempts().get('/left')).not.toBe(first.get('/left'));
  ledger.heal('/slow', 1);
  ledger.record('/slow', 'write', lost, 3);
  expect([first.get('/slow'), second.get('/slow')]).not.toContain(attempts().get('/slow'));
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
