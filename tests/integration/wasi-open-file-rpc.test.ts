import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { MemoryFsSync, layeredFile } from '../../packages/vfs/src/internal/index.ts';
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
