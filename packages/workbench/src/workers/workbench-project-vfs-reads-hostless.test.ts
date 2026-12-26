/**
 * The page's file reads in a hostless owner realm (`workbench-owner-bootstrap.ts`): a failed read
 * leaves the owner as `{ name, message }` only, so the frame the page gets is the same with the
 * mark as without, and carries no stack (the page builds its own error, `project-content-transport.ts`).
 */
import { MemoryFsSync, markHostlessRealm } from '@riftydev/vfs/internal';
import { afterAll, describe, expect, it } from 'vitest';
import { createOwnerVfsAuthority } from './owner-vfs-authority.ts';
import {
  projectReads,
  readDirectoryResult,
  readFileResult,
} from './workbench-project-vfs-reads.ts';

const ROOT = '/projects/p';

function results() {
  const fs = new MemoryFsSync();
  fs.mkdirSync(`${ROOT}/dir`, { recursive: true });
  fs.writeFileSync(`${ROOT}/f.txt`, new Uint8Array([1]));
  fs.symlinkSync('loop', `${ROOT}/loop`);
  const authority = createOwnerVfsAuthority(fs);
  const reads = projectReads({ authority, publicRoot: '/home/project', projectRoot: ROOT });
  const file = (path: string) =>
    readFileResult(reads, ROOT, { type: 'workbench:project-vfs-read-file', requestId: '1', path });
  const dir = (path: string) =>
    readDirectoryResult(reads, ROOT, {
      type: 'workbench:project-vfs-read-directory',
      requestId: '1',
      path,
    });
  return [
    file(`${ROOT}/nope`),
    file(`${ROOT}/f.txt/x`),
    file(`${ROOT}/dir`),
    file(`${ROOT}/loop`),
    dir(`${ROOT}/nope`),
    dir(`${ROOT}/f.txt`),
    dir(`${ROOT}/loop`),
  ];
}

afterAll(() => {
  const record = (globalThis as Record<symbol, Record<string, unknown> | undefined>)[
    Symbol.for('rifty.realm.v1')
  ];
  if (record !== undefined) Reflect.deleteProperty(record, 'vfs.hostless');
});

describe('a failed page read from a hostless owner', () => {
  it('is the frame it is without the mark: name and message, no stack', () => {
    const unmarked = results();
    markHostlessRealm();
    const marked = results();
    expect(marked).toEqual(unmarked);
    for (const frame of marked) {
      expect(frame).toMatchObject({ ok: false });
      expect(Object.keys((frame as { error: object }).error)).toEqual(['name', 'message']);
    }
  });
});
