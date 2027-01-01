/**
 * `PersistLedger`: what a failed replica batch lost, healed by later state. The carry of ADR-0682 §4 is a
 * mark on an entry that its heal ends; a landing that deletes many roots heals what is
 * under them in one pass over the ledger.
 */
import { expect, it } from 'vitest';
import { dirEntry, fileEntry } from './opfs-index-entry.ts';
import { PersistLedger } from './opfs-persist-ledger.ts';
import type { IndexEntry } from './opfs-preload.ts';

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

it('a refused batch takes nothing from the mark of a newer loss of its path', () => {
  const ledger = new PersistLedger();
  ledger.recordBatch([{ paths: ['/f'], op: 'write', sequence: 5 }], lost, 5);
  ledger.recordBatch([{ paths: ['/f'], op: 'write', sequence: 2 }], lost, 5);
  ledger.heal('/f', 3);
  expect(ledger.carried()).toEqual([{ paths: ['/f'], op: 'write', sequence: 5 }]);
});

/** Two ops in a row that never came back from the drain: which ones is not known. */
function lostTwo(): PersistLedger {
  const ledger = new PersistLedger();
  ledger.offered += 2;
  return ledger;
}

it('a rename that landed though its call threw leaves no failure: its own landing heals its targets, directories too', () => {
  const ledger = new PersistLedger();
  ledger.offered += 1;
  ledger.offer = { paths: ['/d', '/e', '/e/f'], op: 'rename' };
  ledger.offerSequence = 5;
  expect([...ledger.failures.keys()]).toEqual(['/d', '/e', '/e/f']);
  ledger.heal('/e', 5, true); // an entry made on the way
  ledger.heal('/e/f', 5);
  ledger.clearUnder('/d', 5);
  expect([...ledger.failures.keys()]).toEqual([]);
});

it('a failure of the whole tree answers for every path, after each recorded one was asked about', () => {
  const ledger = lostTwo();
  expect([...ledger.failures.keys()]).toEqual(['/']);
  ledger.record('/twin/file', 'write', lost, 3);
  const asked: string[] = [];
  const any = ledger.report().anyFailure?.((path) => {
    asked.push(path);
    return false;
  });
  expect(asked).toEqual(['/', '/twin/file']);
  expect(any).toBe(true);
});

it('a retry of the whole tree names the root alone: its batch writes all below it', () => {
  const index = new Map<string, IndexEntry>([
    ['/', dirEntry()],
    ['/d', dirEntry()],
    ['/d/f', fileEntry(1)],
    ['/a', fileEntry(1)],
  ]);
  index.get('/')?.children?.add('d').add('a');
  index.get('/d')?.children?.add('f');
  // Asked for one project only too: the failure answers for every path of it.
  for (const matches of [() => true, (path: string) => path.startsWith('/d/')]) {
    const offered: string[] = [];
    lostTwo().retryReplica(matches, index, ({ op, paths }) =>
      offered.push(`${op} ${paths.join(' ')}`),
    );
    expect(offered).toEqual(['rm /']);
  }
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
