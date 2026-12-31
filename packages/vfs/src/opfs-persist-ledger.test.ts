/**
 * `PersistLedger`: what a failed replica batch lost, healed by later state. The carry of ADR-0682 §4 is a
 * mark on an entry that its heal ends; a landing that deletes many roots heals what is
 * under them in one pass over the ledger.
 */
import { expect, it } from 'vitest';
import type { PersistOperation } from './opfs-drain-scheduler.ts';
import { PersistLedger } from './opfs-persist-ledger.ts';
import type { PersistLoss } from './opfs-sync-types.ts';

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

const losses = (ledger: PersistLedger) => {
  const told = new Map<string, PersistLoss | undefined>();
  ledger.report().anyFailure?.((path, _failure, loss) => {
    told.set(path, loss);
    return false;
  });
  return told;
};

it('the report tells a new attempt at a path from the one it told before', () => {
  const ledger = new PersistLedger();
  const attempt = (path: string) => losses(ledger).get(path)?.attempt;
  ledger.record('/slow', 'write', lost, 1, true);
  ledger.record('/left', 'write', lost, 2);
  const [slow, left] = [attempt('/slow'), attempt('/left')];
  expect(left).toBeTypeOf('number');
  // The same op, past its time before, is refused now.
  ledger.recordBatch([{ paths: ['/slow'], op: 'write', sequence: 1 }], lost, 0);
  const refused = attempt('/slow');
  expect(refused).not.toBe(slow);
  expect(attempt('/left')).toBe(left);
  ledger.heal('/slow', 1);
  ledger.record('/slow', 'write', lost, 3);
  expect([slow, refused]).not.toContain(attempt('/slow'));
});

it('the report groups the paths of a refused batch, and of the later ones that touch them', () => {
  const ledger = new PersistLedger();
  const groups = () => {
    const by = new Map<number | undefined, string[]>();
    for (const [path, loss] of losses(ledger))
      by.set(loss?.group, [...(by.get(loss?.group) ?? []), path]);
    return [...by.values()].map((paths) => paths.sort()).sort();
  };
  let sequence = 0;
  const refuse = (...ops: [PersistOperation['op'], ...string[]][]) =>
    ledger.recordBatch(
      ops.map(([op, ...paths]) => ({ op, paths, sequence: ++sequence })),
      lost,
      0,
    );
  refuse(['rename', '/a', '/b'], ['write', '/c']);
  refuse(['write', '/big']);
  refuse(['write', '/d/x']);
  expect(groups()).toEqual([['/a', '/b', '/c'], ['/big'], ['/d/x']]);
  // The new name again: the removal of the old one goes with it.
  const before = losses(ledger).get('/a')?.attempt;
  refuse(['write', '/b']);
  expect(groups()).toEqual([['/a', '/b', '/c'], ['/big'], ['/d/x']]);
  expect(losses(ledger).get('/a')?.attempt).toBe(before);
  // Above a path: a write says nothing of it, a removal does.
  refuse(['mkdir', '/d']);
  expect(groups()).toEqual([['/a', '/b', '/c'], ['/big'], ['/d'], ['/d/x']]);
  refuse(['rm', '/d'], ['write', '/big']);
  expect(groups()).toEqual([
    ['/a', '/b', '/c'],
    ['/big', '/d', '/d/x'],
  ]);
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
