import { describe, expect, it, vi } from 'vitest';
import {
  ReplicaCorruptionError,
  applyReplicaRecords,
  emptyReplicaEntries,
} from './opfs-replica-codec.ts';
import type { ReplicaImage, ReplicaRecord } from './opfs-replica-types.ts';

const times = { atime: 1, mtime: 2 };
const file = (path: string): ReplicaImage => ({
  kind: 'file',
  path,
  ...times,
  mode: 0o644,
  bytes: new Uint8Array([42]),
});
const dir = (path: string): ReplicaImage => ({ kind: 'dir', path, ...times, mode: 0o755 });
const remove = (path: string): ReplicaRecord => ({ kind: 'delete', path });

describe('replica tombstones', () => {
  it('[fault: observable-order] deletes files and links without walking unrelated keys', () => {
    const entries = emptyReplicaEntries();
    const content = new Map<string, ReplicaImage>();
    const keys = vi.spyOn(entries, 'keys');
    const apply = (...records: ReplicaRecord[]) =>
      applyReplicaRecords(
        entries,
        records.map((record) => ({ record, location: null })),
        content,
      );

    apply(dir('/'), dir('/a'), file('/a/x'), file('/ab'), {
      kind: 'link',
      path: '/l',
      ...times,
      target: '/a',
    });
    apply(remove('/a/x'), remove('/a/x'), remove('/l'));
    expect(keys).not.toHaveBeenCalled();
    expect([...entries.keys()]).toEqual(['/', '/a', '/ab']);
    expect([...content.values()]).toEqual([dir('/'), dir('/a'), file('/ab')]);

    apply(file('/a/x'), remove('/a'), file('/a'));
    expect([...entries.keys()]).toEqual(['/', '/ab', '/a']);
    expect([...content.values()]).toEqual([dir('/'), file('/ab'), file('/a')]);

    apply(remove('/'), file('/new'));
    expect([...entries.keys()]).toEqual(['/', '/new']);
    expect([...content.values()]).toEqual([dir('/'), file('/new')]);
  });

  it('[fault: corrupt-input] a later replacement cannot repair a missing parent', () => {
    const records = [file('/a'), remove('/a'), file('/a/x'), dir('/a')];
    expect(() =>
      applyReplicaRecords(
        emptyReplicaEntries(),
        records.map((record) => ({ record, location: null })),
      ),
    ).toThrow(new ReplicaCorruptionError('Missing parent for /a/x'));
  });
});
