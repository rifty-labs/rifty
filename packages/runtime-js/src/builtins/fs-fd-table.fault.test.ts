/** ADR-0645, the realm's fd table: its limit, and whose fds a process's end closes. */
import type { OpenFile } from '@riftydev/vfs';
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it } from 'vitest';
import './index.ts';
import { spawn } from './child_process.ts';
import { type FdRecord, fdTable } from './fs-fd.ts';
import fs from './fs.ts';

/** The realm's store; `held`: its files opened and not closed. */
function store(): { held: number } {
  const inner = new MemoryFsSync();
  const seen = { held: 0 };
  const open = inner.openFileSync.bind(inner);
  inner.openFileSync = (path): OpenFile => {
    seen.held++;
    const file = open(path);
    const close = file.closeSync.bind(file);
    file.closeSync = () => {
      seen.held--;
      close();
    };
    return file;
  };
  setSyncMirror(inner);
  return seen;
}

afterEach(() => {
  fdTable.clear();
  resetSyncMirror();
});

describe('the fd table', () => {
  // Node 24.16.0 under systemd's default hard limit (524288): it raises the soft one (1024) to it at its
  // start, so 5000 opens under `ulimit -Sn 1024` pass; `ulimit -n 200` answers this EMFILE.
  it('is full at Linux’s limit: EMFILE before the path is touched, and a close makes room', () => {
    store();
    fs.writeFileSync('/f', 'AAAA');
    // All but the last hold the first one's record: as many opens took 4 s on a CI runner.
    const record = fdTable.get(fs.openSync('/f', 'r')) as FdRecord;
    for (let i = 1; i < 524284; i++) fdTable.set(1e9 + i, record);
    const last = fs.openSync('/f', 'r');
    for (const [path, flags] of [
      ['/f', 'r'],
      ['/new', 'w'],
      ['/f', 'w'],
      ['/none', 'r'],
    ] as const)
      expect(() => fs.openSync(path, flags)).toThrow(
        expect.objectContaining({
          code: 'EMFILE',
          errno: -24,
          syscall: 'open',
          path,
          message: `EMFILE: too many open files, open '${path}'`,
        }),
      );
    expect([fs.existsSync('/new'), fs.readFileSync('/f', 'utf8')]).toEqual([false, 'AAAA']);
    fs.closeSync(last);
    fs.closeSync(fs.openSync('/new', 'w'));
    expect(fs.existsSync('/new')).toBe(true);
  });

  it.each([
    ['ends', '', 0],
    ['throws', "throw new Error('x');", 1],
    ['exits', 'process.exit(3);', 3],
  ])('a same-realm child that %s closes its own fds, not its parent’s', async (_n, end, status) => {
    const seen = store();
    fs.writeFileSync('/f', 'AAAA');
    const mine = fs.openSync('/f', 'r');
    fs.writeFileSync(
      '/child.js',
      `const fs = require('fs'); fs.openSync('/f', 'r'); fs.openSync('/f', 'r+'); fs.unlinkSync('/f'); ${end}`,
    );
    const child = spawn('node', ['/child.js']);
    child.stderr?.resume();
    const code = await new Promise((done) => child.on('close', done));
    expect([code, fs.existsSync('/f'), seen.held, fdTable.size]).toEqual([status, false, 1, 1]);
    expect(fs.readFileSync(mine, 'utf8')).toBe('AAAA');
  });

  it('a same-realm child that opens after an await closes its fd too', async () => {
    const seen = store();
    fs.writeFileSync(
      '/child.js',
      "const fs = require('fs'); (async () => { await fs.promises.stat('/'); fs.openSync('/f', 'w'); })();",
    );
    const child = spawn('node', ['/child.js']);
    const code = await new Promise((done) => child.on('close', done));
    expect([code, fs.existsSync('/f'), seen.held, fdTable.size]).toEqual([0, true, 0, 0]);
  });
});
