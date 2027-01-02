/**
 * E60: a replica stored before modes (`mode: null`, ADR-0596) opens a `node_modules/.bin` entry with its
 * execute bit, as npm writes it (npm 11.21.3: a bin is 0o755); every other file and every directory
 * with the Linux defaults. A record with a mode keeps it, in `.bin` too.
 */
import { describe, expect, it } from 'vitest';
import { decodeSegment, encodeSegment } from './opfs-replica-codec.ts';
import { PRE_CHANGE_BIN } from './opfs-replica-pre-change.fixture.ts';
import type { ReplicaRecord } from './opfs-replica-types.ts';

const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
const modes = (records: readonly { record: ReplicaRecord }[]) =>
  Object.fromEntries(
    records.map(({ record }) => [record.path, 'mode' in record ? record.mode : record.kind]),
  );

describe('replica codec — a tree stored before modes (E60)', () => {
  it('[fault: torn-state] gives a .bin entry 0o755, everything else the Linux defaults', async () => {
    const decoded = await decodeSegment(bytesOf(PRE_CHANGE_BIN.segment), PRE_CHANGE_BIN.digest);
    expect(modes(decoded)).toEqual({
      '/p': 0o755,
      '/p/node_modules': 0o755,
      '/p/node_modules/.bin': 0o755,
      '/p/node_modules/.bin/sub': 0o755,
      '/p/node_modules/eslint': 0o755,
      '/p/node_modules/eslint/bin': 0o755,
      '/p/node_modules/@s': 0o755,
      '/p/node_modules/@s/pkg': 0o755,
      '/p/node_modules/@s/pkg/node_modules': 0o755,
      '/p/node_modules/@s/pkg/node_modules/.bin': 0o755,
      '/p/node_modules/.binx': 0o755,
      '/p/x': 0o755,
      '/p/x/.bin': 0o755,
      // npm's bins: a direct entry of any `node_modules/.bin`, nested and scoped owners too.
      '/p/node_modules/.bin/eslint': 0o755,
      '/p/node_modules/@s/pkg/node_modules/.bin/tool': 0o755,
      // Not a bin: a file under a directory of `.bin`, a shim's target, `.binx`, a `.bin` of no
      // `node_modules`, a project file.
      '/p/node_modules/.bin/sub/x': 0o644,
      '/p/node_modules/eslint/bin/eslint.js': 0o644,
      '/p/node_modules/.binx/fake': 0o644,
      '/p/x/.bin/y': 0o644,
      '/p/run.sh': 0o644,
    });
  });

  it('a record with a mode keeps it, in .bin too', async () => {
    const records: ReplicaRecord[] = [
      { kind: 'dir', path: '/p/node_modules/.bin', atime: 1, mtime: 1, mode: 0o700 },
      {
        kind: 'file',
        path: '/p/node_modules/.bin/plain',
        atime: 1,
        mtime: 1,
        mode: 0o644,
        bytes: new Uint8Array([1]),
      },
    ];
    const { bytes, digest } = await encodeSegment(
      records,
      records.map((r) => r.path),
    );
    expect(modes(await decodeSegment(bytes, digest))).toEqual({
      '/p/node_modules/.bin': 0o700,
      '/p/node_modules/.bin/plain': 0o644,
    });
  });

  // Control: every permission value in and out of `.bin` decodes to itself (a rule reaching a
  // recorded mode reds these rows).
  it('a tree written by this codec opens with exactly its modes', async () => {
    const records: ReplicaRecord[] = [];
    for (let mode = 0; mode <= 0o7777; mode += 0o111)
      for (const dir of ['/p/node_modules/.bin', '/p/src'])
        records.push({
          kind: 'file',
          path: `${dir}/f${mode.toString(8)}`,
          atime: 1,
          mtime: 1,
          mode,
          bytes: new Uint8Array(),
        });
    const { bytes, digest } = await encodeSegment(
      records,
      records.map((r) => r.path),
    );
    const decoded = await decodeSegment(bytes, digest);
    expect(modes(decoded)).toEqual(modes(records.map((record) => ({ record }))));
  });
});
