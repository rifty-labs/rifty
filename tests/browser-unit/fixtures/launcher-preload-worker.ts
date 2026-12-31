/// <reference lib="webworker" />
import { link } from '@riftydev/npm-client';
import { runNodeEntry } from '@riftydev/runtime-js/builtins/node-entry';
import { installProcessGlobals } from '@riftydev/runtime-js/builtins/process';
import { syncMirror } from '@riftydev/vfs';
import { installOpfsFs } from '@riftydev/vfs/internal/opfs';
import { SyncMirrorVfs } from '../../../packages/workbench/src/glue/sync-mirror-vfs.ts';

declare const self: DedicatedWorkerGlobalScope;

const text = new TextEncoder();

/** `bin` as npm-client links it on per-file OPFS, run after `-r /pre.cjs`: what the program wrote. */
async function run(bin: string, source: string, preload: string) {
  const root = await navigator.storage.getDirectory();
  const { fsSync } = await installOpfsFs(
    await root.getDirectoryHandle(crypto.randomUUID(), { create: true }),
    { layout: 'files' },
  );
  try {
    installProcessGlobals();
    const fs = new SyncMirrorVfs();
    const files = { [bin]: text.encode(source) };
    await link(fs, '/', [{ name: 'cli', version: '1.0.0', dependencies: {}, bin, files }]);
    await fs.writeFile('/pre.cjs', preload);
    (globalThis as unknown as { process: { execArgv: string[] } }).process.execArgv = [
      '-r',
      '/pre.cjs',
    ];
    const entryPath = '/node_modules/.bin/cli';
    await runNodeEntry({ vfs: syncMirror(), cwd: '/', entryPath, bin: true });
    return [await fs.readFileText(entryPath), await fs.readFileText('/ran')];
  } finally {
    await fsSync.flush();
    fsSync.closeAll();
  }
}

self.onmessage = ({ data }) => {
  void run(data.bin, data.source, data.preload).then(
    (result) => self.postMessage({ result }),
    (error: unknown) => self.postMessage({ error: String(error) }),
  );
};
