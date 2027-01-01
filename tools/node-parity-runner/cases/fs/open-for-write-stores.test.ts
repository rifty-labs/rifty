// The open-for-writing table where the file system is another realm's (`RunInRiftyOptions.remoteStore`),
// a guest's one-exchange open (ADR-0645): a child's bare store, and each writable mount of a
// Workbench guest. Each answer against Node's; the parity lane holds the in-realm store to it.
import { beforeAll, describe, expect, it } from 'vitest';
import { normalise } from '../../src/diff.ts';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import { openForWriteTable } from './open-for-write-table.case.ts';

let node: string[];
beforeAll(async () => {
  node = normalise(await runInNode(openForWriteTable('/app'))).split('\n');
}, 90_000);

describe('an open for writing at a remote store answers as Node', () => {
  for (const [name, cwd, guestMounts] of [
    ['bare', '/app', undefined],
    ['the project', '/home/project/app', true],
    ['/tmp', '/tmp/app', true],
    ['home', '/home/rifty/app', true],
  ] as const)
    it(name, async () => {
      const out = await runInRifty(openForWriteTable(cwd), { remoteStore: true, guestMounts });
      const rows = normalise(out).split('\n');
      expect(node.length).toBeGreaterThan(5000);
      expect(rows.length).toBe(node.length);
      // The rows that differ, not two texts of thousands of lines.
      expect(rows.filter((row, i) => row !== node[i])).toEqual([]);
    }, 90_000);
});
