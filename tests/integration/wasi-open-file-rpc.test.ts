import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { MemoryFsSync, VfsError, layeredFile } from '../../packages/vfs/src/internal/index.ts';
import { WASI_POLL_JS } from '../../tools/node-parity-runner/cases/wasi/poll-guest.ts';
import { twinHost } from './fixtures/twin-host.ts';
import { build, publish } from './fixtures/wasi-publish.ts';

// Count only the two paths in the real owner store, before the harness tears down.
class Owner extends MemoryFsSync {
  readonly events: string[] = [];
  override openFileSync(path: string) {
    const file = super.openFileSync(path);
    if (path !== '/project/bundle' && path !== '/project/bundle.tmp') return file;
    this.events.push(`open ${path}`);
    return {
      ...layeredFile(file, {}),
      closeSync: () => {
        this.events.push(`close ${file.pathSync() ?? 'unlinked'}`);
        file.closeSync();
      },
    };
  }
}

it('WASI over kernel RPC releases the replaced file on the next open and leftovers on worker exit', async () => {
  const host = await twinHost();
  const cwd = mkdtempSync(join(tmpdir(), 'wasi-publish-'));
  try {
    writeFileSync(join(cwd, 'build.cjs'), build);
    writeFileSync(join(cwd, 'publish.cjs'), publish);
    const stdout = execFileSync(process.execPath, ['build.cjs'], { cwd, encoding: 'utf8' }).trim();
    const store = new Owner();
    store.loadFixture({ '/project/build.cjs': build, '/project/publish.cjs': publish });
    expect(await host.run(store, '/project/build.cjs')).toEqual({ code: 0, stdout, stderr: '' });
    expect(store.events).toEqual([
      'open /project/bundle',
      'open /project/bundle.tmp',
      'close unlinked',
      'open /project/bundle',
      'close /project/bundle',
      'close /project/bundle',
    ]);
    for (const file of ['bundle', 'bundle.tmp']) {
      expect(
        Buffer.compare(store.readFileBytesSync(`/project/${file}`), readFileSync(join(cwd, file))),
      ).toBe(0);
    }
  } finally {
    host.close();
    rmSync(cwd, { recursive: true });
  }
}, 60_000);

// Node 24.16/Linux, RLIMIT_FSIZE = 262147, append 262181 B to "aaa":
// both calls return success and 262144 bytes. Only fd_write moves the cursor.
it('quota fault on the second frame gives WASI a short write, while node:fs keeps its error', async () => {
  const host = await twinHost();
  try {
    class LimitedStore extends MemoryFsSync {
      override openFileSync(path: string) {
        const file = super.openFileSync(path);
        if (path !== '/project/log') return file;
        let frame = 0;
        return layeredFile(file, {
          change(at, kind, apply) {
            if (kind === 'write' && ++frame === 2) throw new VfsError('EDQUOT', at);
            return apply();
          },
        });
      }
    }
    const store = new LimitedStore();
    const program = `${WASI_POLL_JS}
      const fs = require('node:fs');
      for (const op of ['fd_write','fd_pwrite']) {
        fs.writeFileSync('log','aaa');
        if (calls.path_open(3,0,...name('log'),0,102n,0n,1,0)) throw Error('open');
        const fd = view.getUint32(0,true);
        bytes.fill(120,16384,49152);
        for (let i=0;i<9;i++) {
          view.setUint32(8+i*8,16384,true);
          view.setUint32(12+i*8,i===8?37:32768,true);
        }
        const rc = op === 'fd_write' ? calls.fd_write(fd,8,9,100) : calls.fd_pwrite(fd,8,9,3n,100);
        if (calls.fd_tell(fd,104)) throw Error('tell');
        const n = view.getUint32(100,true);
        console.log(op,rc,n,Number(view.getBigUint64(104,true)),fs.statSync('log').size);
        if (!rc && n === 262144 && calls.fd_write(fd,72,1,100)) throw Error('retry tail');
        if (calls.fd_close(fd)) throw Error('close');
        console.log(fs.readFileSync('log','utf8') === 'aaa' + 'x'.repeat(262181));
      }
      const fd = fs.openSync('log','a');
      try { fs.writeSync(fd, Buffer.alloc(262181)); }
      catch (error) { console.log(error.code, error.syscall); }
      finally { fs.closeSync(fd); }`;
    store.loadFixture({ '/project/main.cjs': program });
    expect(await host.run(store, '/project/main.cjs')).toEqual({
      code: 0,
      stderr: '',
      stdout:
        'fd_write 0 262144 262147 262147\ntrue\nfd_pwrite 0 262144 0 262147\ntrue\nEDQUOT write',
    });
  } finally {
    host.close();
  }
}, 60_000);
