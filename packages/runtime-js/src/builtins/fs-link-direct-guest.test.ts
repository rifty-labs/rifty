/**
 * A guest's directory proof (vfs `links-direct.test.ts`) over the real sync bridge: `SyncRpcFsSync`,
 * SAB ring, dispatcher, owner handlers, memory store. The proof must name the directory the walk
 * and the operation name: a lone surrogate keeps its spelling on JSON requests and becomes U+FFFD
 * on binary ones (backlog `runtime-js/fs-path-lone-surrogate-not-node`). Here a link at the lone
 * surrogate's name and a directory at U+FFFD: each operation through the link answers as Node.
 */
import * as node from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SabRing, SyncRpcClient, SyncRpcDispatcher, createSabRing } from '@riftydev/kernel';
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installRuntimeJsFsHandlers } from '../ipc/fs-handlers.ts';
import { SyncRpcFsSync } from '../ipc/sync-rpc-fs.ts';
import fs from './fs.ts';

type Api = typeof node;
const CUT = '😀'.slice(0, 1);

let owner = new MemoryFsSync();
let dispatcher: SyncRpcDispatcher;
let real: string;
beforeEach(() => {
  // `SyncRpcClient` lives in a Worker realm; its probe wants these.
  vi.stubGlobal('WorkerGlobalScope', function WorkerGlobalScope() {});
  vi.stubGlobal('postMessage', () => {});
  real = node.mkdtempSync(join(tmpdir(), 'link-direct-guest-'));
  dispatcher = new SyncRpcDispatcher({ pollIntervalMs: 60_000 });
  installRuntimeJsFsHandlers(dispatcher, () => owner);
  const { sab, ring } = createSabRing();
  const caller = SabRing.attach(sab, ring.payloadCapacity);
  dispatcher.attach(ring);
  const write = caller.writeRequest.bind(caller);
  caller.writeRequest = (frame: Uint8Array) => {
    write(frame);
    dispatcher.pumpOnce(ring);
  };
  const client = new SyncRpcClient(caller);
  setSyncMirror(
    new SyncRpcFsSync(
      (m, p) => client.call(m, p),
      (m, p) => client.callBinary(m, p),
    ),
  );
});
afterEach(() => {
  dispatcher.detachAll();
  resetSyncMirror();
  owner = new MemoryFsSync();
  vi.unstubAllGlobals();
  node.rmSync(real, { recursive: true, force: true });
});

const OPS: Record<string, (api: Api, base: string) => void> = {
  rename: (api, base) => api.renameSync(`${base}/src`, `${base}/${CUT}/x`),
  "writeFile 'wx'": (api, base) => api.writeFileSync(`${base}/${CUT}/x`, 'W', { flag: 'wx' }),
  "open 'wx'": (api, base) => api.closeSync(api.openSync(`${base}/${CUT}/x`, 'wx')),
  'copyFile COPYFILE_EXCL': (api, base) =>
    api.copyFileSync(`${base}/src`, `${base}/${CUT}/x`, api.constants.COPYFILE_EXCL),
  'link from a directory': (api, base) => api.linkSync(`${base}/dir`, `${base}/${CUT}/x`),
};

/** The answer and what `dir` (the link's target) holds after it. */
function run(api: Api, base: string, op: (api: Api, base: string) => void) {
  api.mkdirSync(`${base}/dir`, { recursive: true });
  api.symlinkSync('dir', `${base}/${CUT}`);
  api.mkdirSync(`${base}/\uFFFD`, { recursive: true });
  api.writeFileSync(`${base}/src`, 'S');
  let answer = 'ok';
  try {
    op(api, base);
  } catch (error) {
    const { code, syscall } = error as NodeJS.ErrnoException;
    answer = `${code} ${syscall}`;
  }
  return { answer, dir: api.readdirSync(`${base}/dir`) };
}

describe('a link at a lone surrogate, a directory at U+FFFD: through the link, as Node', () => {
  for (const [name, op] of Object.entries(OPS))
    it(name, () => {
      expect(run(fs as unknown as Api, '/w', op)).toEqual(run(node, real, op));
    });
});
