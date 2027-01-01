/**
 * The store a case's fs calls read: the memory store, or (`RunInRiftyOptions.opfsStore`) rifty's
 * OPFS-backed one in its `replica` layout (the one that keeps links and modes), as a Worker realm
 * builds it. Node has no OPFS: the browser's handles are stubs that refuse and the replica's
 * commits are taken by a sink, so persistence is not under test (browser-unit
 * `replica-persistence.spec.ts` is) — the store's sync mirror, which every fs call walks, is.
 */
import { type FsSync, OpfsFsSync } from '@riftydev/vfs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { installRuntimeJsFsHandlers } from '../../../packages/runtime-js/src/ipc/fs-handlers.ts';
import { SyncRpcFsSync } from '../../../packages/runtime-js/src/ipc/sync-rpc-fs.ts';
import { createGuestLayout } from '../../../packages/workbench/src/workers/guest-layout.ts';
import { ProjectTerminalFsSync } from '../../../packages/workbench/src/workers/project-terminal-namespace.ts';
import type { RunInRiftyOptions } from './run-in-rifty-options.ts';

const refused = (): Promise<never> => Promise.reject(new Error('no OPFS in Node'));

/**
 * `remoteStore`: another realm has the store, as a guest process's owner does.
 * `guestMounts`: a Workbench guest's namespace (ADR-0531) over the memory store — the project at
 * `/home/project`, `/tmp`, `/home/rifty`, and a read-only twin mount at `/ro` holding the file `/ro/f`.
 */
class GuestMountsStore extends ProjectTerminalFsSync {
  constructor(remoteStore?: boolean, memory = new MemoryFsSync()) {
    super(
      remoteStore ? remoteOf(memory) : memory,
      createGuestLayout('/home/project', '/owner/project'),
    );
    memory.mkdirSync('/owner/project', { recursive: true });
    memory.loadFixture({ '/owner/ro/f': 'R' });
    this.mountTwin('/ro', '/owner/ro');
  }

  /** No setup: `validateRunOptions` refuses it (rooted at `/`, above every mount). */
  loadFixture(_files: Readonly<Record<string, string>>): void {}
}

/** `owner` as a guest realm has it: the real client and handlers, frames as JSON or binary bodies. */
function remoteOf(owner: FsSync): SyncRpcFsSync {
  type Handler = (request: unknown) => unknown;
  type Options = { decodeBinaryRequest?: (body: Uint8Array) => unknown };
  const handlers = new Map<string, { run: Handler; options?: Options }>();
  const register = (method: string, run: Handler, options?: Options) =>
    void handlers.set(method, { run, options });
  installRuntimeJsFsHandlers({ register } as never, () => owner);
  const json = (value: unknown) =>
    value === undefined || value instanceof Uint8Array ? value : JSON.parse(JSON.stringify(value));
  const answer = (method: string, request: unknown): unknown => {
    try {
      return json(handlers.get(method)?.run(request));
    } catch (error) {
      const { name, message, code, path } = error as Error & { code?: string; path?: string };
      throw Object.assign(new Error(message), { name, code, path });
    }
  };
  return new SyncRpcFsSync(
    (method, request) => answer(method, json(request)),
    (method, body) => answer(method, handlers.get(method)?.options?.decodeBinaryRequest?.(body)),
  );
}

export function caseStore({
  opfsStore,
  guestMounts,
  remoteStore,
}: Pick<RunInRiftyOptions, 'opfsStore' | 'guestMounts' | 'remoteStore'>): FsSync &
  Pick<MemoryFsSync, 'loadFixture'> {
  if (guestMounts) return new GuestMountsStore(remoteStore);
  if (!opfsStore) {
    const memory = new MemoryFsSync();
    if (!remoteStore) return memory;
    return Object.assign(remoteOf(memory), { loadFixture: memory.loadFixture.bind(memory) });
  }
  const root = {
    kind: 'directory',
    name: '',
    isSameEntry: () => Promise.resolve(false),
    getFileHandle: refused,
    getDirectoryHandle: refused,
    removeEntry: refused,
    resolve: () => Promise.resolve([]),
    entries: () => {
      throw new Error('no OPFS in Node');
    },
  } as unknown as FileSystemDirectoryHandle;
  // `OpfsFsSync.isSupported` reads the realm (a Worker with sync-access file handles): Node is
  // not one, so that reading is supplied for the construction.
  const admits = Object.getOwnPropertyDescriptor(OpfsFsSync, 'isSupported');
  Object.defineProperty(OpfsFsSync, 'isSupported', { configurable: true, value: () => true });
  try {
    return new OpfsFsSync(
      root,
      { readFile: refused, writeFile: refused, rm: refused },
      {
        replica: {
          assertWritable: () => {},
          commit: () => Promise.resolve({ base: false }),
          closeAfter: () => {},
        },
      },
    );
  } finally {
    if (admits) Object.defineProperty(OpfsFsSync, 'isSupported', admits);
  }
}
