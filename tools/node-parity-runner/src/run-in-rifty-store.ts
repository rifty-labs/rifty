/**
 * The store a case's fs calls read: the memory store, or (`RunInRiftyOptions.opfsStore`) rifty's
 * OPFS-backed one in its `replica` layout (the one that keeps links and modes), as a Worker realm
 * builds it. Node has no OPFS: the browser's handles are stubs that refuse and the replica's
 * commits are taken by a sink, so persistence is not under test (browser-unit
 * `replica-persistence.spec.ts` is) — the store's sync mirror, which every fs call walks, is.
 */
import { OpfsFsSync } from '@riftydev/vfs';
import { MemoryFsSync, dirname } from '@riftydev/vfs/internal';
import { createGuestLayout } from '../../../packages/workbench/src/workers/guest-layout.ts';
import { ProjectTerminalFsSync } from '../../../packages/workbench/src/workers/project-terminal-namespace.ts';

const refused = (): Promise<never> => Promise.reject(new Error('no OPFS in Node'));

/**
 * `guestMounts`: a Workbench guest's namespace (ADR-0531) over the memory store — the project at
 * `/home/project`, `/tmp`, `/home/rifty`, and a read-only twin mount at `/ro` holding the file `/ro/f`.
 */
class GuestMountsStore extends ProjectTerminalFsSync {
  constructor(memory = new MemoryFsSync()) {
    super(memory, createGuestLayout('/home/project', '/owner/project'));
    memory.mkdirSync('/owner/project', { recursive: true });
    memory.loadFixture({ '/owner/ro/f': 'R' });
    this.mountTwin('/ro', '/owner/ro');
  }

  loadFixture(files: Readonly<Record<string, string>>): void {
    for (const [path, text] of Object.entries(files)) {
      this.mkdirSync(dirname(path), { recursive: true });
      this.writeFileSync(path, new TextEncoder().encode(text));
    }
  }
}

export function caseStore(
  opfs: boolean | undefined,
  guestMounts?: boolean,
): MemoryFsSync | OpfsFsSync | GuestMountsStore {
  if (guestMounts) return new GuestMountsStore();
  if (!opfs) return new MemoryFsSync();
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
