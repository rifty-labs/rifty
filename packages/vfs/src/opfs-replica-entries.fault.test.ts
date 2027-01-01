/**
 * Fault classes: torn-state, corrupt-input, sibling-drift (docs/process/rules/fault-classes.md). A
 * delete record costs what it deletes, and does exactly what the walk over every entry did. That walk
 * is kept here as the reference ({@link walkingApply}); seeded random batches go through both: applied,
 * dropped as a refused commit drops them, applied anew as a whole tree, replayed with contents. Compared
 * at each step: entries and contents, in order, and the error.
 * Cost is counted, never timed: each call of a Map or Set method and each step of their iterators.
 */
import { describe, expect, it } from 'vitest';
import {
  type CommittedReplicaEntry,
  ReplicaCorruptionError,
  type ReplicaEntries,
  applyReplicaRecords,
  emptyReplicaEntries,
} from './opfs-replica-codec.ts';
import type { ReplicaImage, ReplicaRecord } from './opfs-replica-types.ts';
import { dirnameNormalized } from './path.ts';
import { collectionWork, seeded } from './replica-cost.fixture.ts';

type Applied = { record: ReplicaRecord; location: null }[];
const applied = (records: readonly ReplicaRecord[]): Applied =>
  records.map((record) => ({ record, location: null }));

/** `applyReplicaRecords` as it was before the entries knew their children. */
function walkingApply(
  entries: Map<string, CommittedReplicaEntry>,
  records: Applied,
  content?: Map<string, ReplicaImage>,
): void {
  const corrupt = (message: string): never => {
    throw new ReplicaCorruptionError(message);
  };
  for (const { record, location } of records) {
    if (record.kind === 'delete') {
      const prefix = record.path === '/' ? '/' : `${record.path}/`;
      for (const path of entries.keys()) {
        if (path !== '/' && (path === record.path || path.startsWith(prefix))) {
          entries.delete(path);
          content?.delete(path);
        }
      }
      continue;
    }
    const parent = record.path === '/' ? null : entries.get(dirnameNormalized(record.path));
    if (record.path !== '/' && parent?.kind !== 'dir') corrupt(`Missing parent for ${record.path}`);
    const previous = entries.get(record.path);
    if (previous && previous.kind !== record.kind)
      corrupt(`Kind replacement without deletion at ${record.path}`);
    if (record.path === '/' && record.kind !== 'dir') corrupt('Replica root is not a directory');
    entries.set(record.path, {
      path: record.path,
      atime: record.atime,
      mtime: record.mtime,
      ...(record.kind === 'link'
        ? { kind: record.kind, target: record.target }
        : { kind: record.kind, mode: record.mode }),
      location,
    });
    content?.set(record.path, record);
  }
}
const walkingEmpty = () =>
  new Map<string, CommittedReplicaEntry>([
    ['/', { kind: 'dir', path: '/', atime: 0, mtime: 0, mode: 0o755, location: null }],
  ]);

const dir = (path: string, mtime = 1): ReplicaImage => ({
  kind: 'dir',
  path,
  atime: 1,
  mtime,
  mode: 0o755,
});
const file = (path: string, mtime = 1): ReplicaImage => ({
  kind: 'file',
  path,
  atime: 1,
  mtime,
  mode: 0o644,
  bytes: new Uint8Array([mtime & 255]),
});
const link = (path: string, target = 'a', mtime = 1): ReplicaImage => ({
  kind: 'link',
  path,
  atime: 1,
  mtime,
  target,
});
const remove = (path: string): ReplicaRecord => ({ kind: 'delete', path });

const state = (entries: ReplicaEntries) => [...entries.values()];
const thrown = (run: () => void): string | null => {
  try {
    run();
    return null;
  } catch (error) {
    return `${(error as Error).name}: ${(error as Error).message}`;
  }
};

/** Prefixes of one another, one letter in two spellings and two cases, a space, what sorts by `/`. */
const NAMES = [
  'a',
  'a.txt',
  'ab',
  'a b',
  'a-',
  'a0',
  'A',
  '\u00e9',
  'e\u0301',
  '\u00c9',
  'b',
  '深',
];

/** One batch: mostly what a tree allows, in any order, and now and then what is corrupt. */
function batch(r: ReturnType<typeof seeded>, known: () => string[], at: number): ReplicaRecord[] {
  const records: ReplicaRecord[] = [];
  const paths = known();
  const child = (parent: string) => `${parent === '/' ? '' : parent}/${r.pick(NAMES)}`;
  for (let i = r.int(8) + 1; i > 0; i--) {
    const path = r.next() < 0.5 ? r.pick(paths) : child(r.pick(paths));
    const roll = r.next();
    if (roll < 0.02) records.push(remove('/'));
    else if (roll < 0.4) records.push(remove(path));
    else if (roll < 0.5 && records.length > 0) records.push(r.pick(records));
    else {
      const image = r.pick([dir, dir, file, link])(path, at as never);
      // A replaced entry is deleted first; without it: refused, or the same kind anew.
      if (r.next() < 0.75 && path !== '/') records.push(remove(path));
      records.push(path === '/' && r.next() < 0.95 ? dir('/', at) : image);
      paths.push(path);
    }
  }
  return records;
}

describe('replica entries: a delete does what the walk over all of them did', () => {
  it('[fault: torn-state] 4 000 seeded scripts: landed, refused, compacted and replayed batches', () => {
    const seen = { deleted: 0, refused: 0, dropped: 0, base: 0, replayed: 0 };
    for (let seed = 1; seed <= 4000; seed++) {
      const r = seeded(seed);
      let entries = emptyReplicaEntries();
      let reference = walkingEmpty();
      let log: ReplicaRecord[][] = [];
      for (let step = 1; step <= 12; step++) {
        const base = r.next() < 0.08;
        const records = base
          ? [...reference.values()].map((e) =>
              e.kind === 'link'
                ? link(e.path, e.target, e.mtime)
                : (e.kind === 'dir' ? dir : file)(e.path, e.mtime),
            )
          : batch(r, () => [...reference.keys()], step);
        const next = base ? emptyReplicaEntries() : entries.next();
        const expected = base ? walkingEmpty() : new Map(reference);
        const error = thrown(() => applyReplicaRecords(next, applied(records)));
        expect(error, `seed ${seed} step ${step}`).toBe(
          thrown(() => walkingApply(expected, applied(records))),
        );
        // As far as it came, also when refused half way.
        expect(state(next), `seed ${seed} step ${step}`).toEqual([...expected.values()]);
        expect([...next.keys()]).toEqual([...expected.keys()]);
        // The entries it was copied from are what they were.
        expect(state(entries)).toEqual([...reference.values()]);
        seen.deleted += records.filter((record) => record.kind === 'delete').length;
        if (error) seen.refused++;
        else if (r.next() < 0.2) seen.dropped++;
        else {
          entries = next;
          reference = expected;
          log = base ? [records] : [...log, records];
          if (base) seen.base++;
        }
        if (r.next() < 0.1) {
          entries = emptyReplicaEntries();
          const contents = new Map<string, ReplicaImage>();
          const replayed = walkingEmpty();
          const walked = new Map<string, ReplicaImage>();
          for (const segment of log) {
            applyReplicaRecords(entries, applied(segment), contents);
            walkingApply(replayed, applied(segment), walked);
          }
          expect(state(entries), `seed ${seed} step ${step} replay`).toEqual([
            ...replayed.values(),
          ]);
          expect([...contents], `seed ${seed} step ${step} replay`).toEqual([...walked]);
          seen.replayed++;
        }
      }
    }
    // Each kind of batch was there, not only allowed for.
    for (const count of Object.values(seen)) expect(count).toBeGreaterThan(1000);
  });

  it.each([
    ['/a', ['/', '/a.txt', '/a b', '/a-', '/a0', '/ab', '/ab/a', '/A', '/b', '/b/a', '/b/a/a']],
    [
      '/ab',
      ['/', '/a', '/a/b', '/a/b/c', '/a.txt', '/a b', '/a-', '/a0', '/A', '/b', '/b/a', '/b/a/a'],
    ],
    [
      '/b/a',
      ['/', '/a', '/a/b', '/a/b/c', '/a.txt', '/a b', '/a-', '/a0', '/ab', '/ab/a', '/A', '/b'],
    ],
    [
      '/a/b',
      ['/', '/a', '/a.txt', '/a b', '/a-', '/a0', '/ab', '/ab/a', '/A', '/b', '/b/a', '/b/a/a'],
    ],
    ['/', ['/']],
  ])('%s deleted leaves the names it is a prefix of', (path, left) => {
    const entries = emptyReplicaEntries();
    const contents = new Map<string, ReplicaImage>();
    const tree = [
      dir('/a'),
      dir('/a/b'),
      file('/a/b/c'),
      file('/a.txt'),
      dir('/a b'),
      file('/a-'),
      file('/a0'),
      dir('/ab'),
      file('/ab/a'),
      dir('/A'),
      dir('/b'),
      dir('/b/a'),
      file('/b/a/a'),
    ];
    applyReplicaRecords(entries, applied([dir('/'), ...tree, remove(path)]), contents);
    expect([...entries.keys()].sort()).toEqual([...left].sort());
    expect([...contents.keys()].sort()).toEqual([...left].sort());
  });

  it('nothing is below a file, a link or a missing path, so its delete is of that one entry', () => {
    for (const leaf of [file('/p'), link('/p', '/d')]) {
      const entries = emptyReplicaEntries();
      applyReplicaRecords(entries, applied([dir('/d'), file('/d/x'), leaf]));
      expect(() => applyReplicaRecords(entries, applied([file('/p/x')]))).toThrow(
        'Missing parent for /p/x',
      );
      applyReplicaRecords(entries, applied([remove('/p'), remove('/p'), remove('/q/r')]));
      expect([...entries.keys()]).toEqual(['/', '/d', '/d/x']);
      // The name is free for another kind in the same batch, and what was below it is not back.
      applyReplicaRecords(entries, applied([dir('/p'), file('/p/x'), remove('/p'), dir('/p')]));
      expect([...entries.keys()]).toEqual(['/', '/d', '/d/x', '/p']);
      expect(() => applyReplicaRecords(entries, applied([remove('/d'), file('/d/x')]))).toThrow(
        'Missing parent for /d/x',
      );
    }
  });

  it('[fault: torn-state] a commit that did not land leaves the entries their own children', () => {
    const entries = emptyReplicaEntries();
    applyReplicaRecords(entries, applied([dir('/d'), dir('/d/e'), file('/d/e/x'), file('/d/y')]));
    // It removed some, added others, moved a directory: then the disk refused it.
    const refused = entries.next();
    applyReplicaRecords(refused, applied([remove('/d/e'), file('/d/new'), dir('/f'), dir('/f/e')]));
    applyReplicaRecords(entries, applied([file('/d/later'), remove('/d')]));
    expect([...entries.keys()]).toEqual(['/']);
  });
});

/** Of one delete record. `files`: how many the directory holds. */
const COST = { file: 4, missing: 1, directory: (files: number) => 7 + 4 * files };

/** A store of `n` entries below `/n`, a hundred to a directory; beside it `/flat` with `n` files. */
function store(n: number): ReplicaEntries {
  const entries = emptyReplicaEntries();
  const records: ReplicaRecord[] = [dir('/n'), dir('/flat')];
  for (let d = 0; d < n / 100; d++) {
    records.push(dir(`/n/${d}`));
    for (let f = 1; f < 100; f++) records.push(file(`/n/${d}/${f}`));
  }
  for (let f = 0; f < n; f++) records.push(file(`/flat/${f}`));
  applyReplicaRecords(entries, applied(records));
  return entries;
}

describe('replica entries: the cost of a delete, in Map and Set steps', () => {
  it.each([1000, 100_000])('in a store of 2 × %i entries it is that of what it deletes', (n) => {
    const entries = store(n);
    const cost = (...records: ReplicaRecord[]) =>
      collectionWork(() => applyReplicaRecords(entries, applied(records)));
    // Exact, so the same for both sizes.
    expect(cost(remove('/n/3/7'))).toBe(COST.file);
    expect(cost(remove('/flat/7'))).toBe(COST.file);
    expect(cost(remove('/n/3/7'))).toBe(COST.missing);
    applyReplicaRecords(entries, applied([link('/n/3/7', '/n')]));
    expect(cost(remove('/n/3/7'))).toBe(COST.file);
    // 98 files left in it.
    expect(cost(remove('/n/3'))).toBe(COST.directory(98));
    expect(cost(remove('/n/4'))).toBe(COST.directory(99));
    applyReplicaRecords(entries, applied([dir('/e')]));
    expect(cost(remove('/e'))).toBe(6);
  });

  it.each([1000, 100_000])('a landed commit hands its children on: store of 2 × %i', (n) => {
    const landed = store(n).next();
    const records = applied([remove('/n/3')]);
    expect(collectionWork(() => applyReplicaRecords(landed, records))).toBe(COST.directory(99));
    // One that did not land: they are read again, once.
    landed.next();
    const again = (path: string) =>
      collectionWork(() => applyReplicaRecords(landed, applied([remove(path)])));
    expect(again('/n/4')).toBeGreaterThan(n);
    expect(again('/n/5')).toBe(COST.directory(99));
  });

  it('a loop of new names, created and deleted, leaves nothing to visit', () => {
    const entries = store(1000);
    for (let i = 0; i < 20_000; i++)
      applyReplicaRecords(
        entries,
        applied([dir(`/n/3/t${i}`), file(`/n/3/t${i}/x`), remove(`/n/3/t${i}`)]),
      );
    expect(collectionWork(() => applyReplicaRecords(entries, applied([remove('/n/3')])))).toBe(
      COST.directory(99),
    );
  });

  it('the counter sees the walk it replaces', () => {
    const entries = new Map([...store(1000).values()].map((entry) => [entry.path, entry]));
    const size = entries.size;
    expect(
      collectionWork(() => walkingApply(entries, applied([remove('/n/3/7')]))),
    ).toBeGreaterThan(size);
  });
});
