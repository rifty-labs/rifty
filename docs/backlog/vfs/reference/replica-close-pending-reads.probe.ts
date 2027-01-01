// Reads an embedder starts before `closeAll()`, in the same turn, with an op pending (replica) —
// and the same over the per-file layout. For `../replica-close-rejects-reads-behind-a-pending-op.md`.
// Real `createReplicaPair` / `OpfsVfs` + `OpfsFsSync`; only the native OPFS handles are supplied.
// From the repository root: node --experimental-transform-types --no-warnings docs/backlog/vfs/reference/replica-close-pending-reads.probe.ts
import { createReplicaPair } from '../../../../packages/vfs/src/opfs-replica.ts';
import { OpfsFsSync } from '../../../../packages/vfs/src/opfs-sync.ts';
import { OpfsVfs } from '../../../../packages/vfs/src/opfs.ts';
import type { Vfs } from '../../../../packages/vfs/src/types.ts';

const enc = (text: string) => new TextEncoder().encode(text);

/** Replica: a flat map of files (segments, HEAD), as `native-replica.test-fixture.ts`. */
function replicaRoot(files: Map<string, Uint8Array<ArrayBuffer>>): FileSystemDirectoryHandle {
  const directory = {
    getDirectoryHandle: async () => directory,
    async *[Symbol.asyncIterator]() {
      yield ['.rifty-replica-v1', directory];
    },
    async getFileHandle(name: string, options?: { create?: boolean }) {
      if (!files.has(name) && !options?.create) throw new DOMException('missing', 'NotFoundError');
      return new NativeFile(
        () => files.get(name),
        (bytes) => files.set(name, bytes),
        name,
      );
    },
    removeEntry: async (name: string) => files.delete(name),
  };
  return directory as unknown as FileSystemDirectoryHandle;
}

class NativeFile {
  constructor(
    readonly read: () => Uint8Array<ArrayBuffer> | undefined,
    readonly write: (bytes: Uint8Array<ArrayBuffer>) => void,
    readonly name: string,
  ) {}
  readonly kind = 'file';
  async getFile() {
    return new File([this.read() ?? new Uint8Array()], this.name);
  }
  async createSyncAccessHandle() {
    return { close() {} };
  }
  async createWritable() {
    const chunks: Uint8Array[] = [];
    return {
      write: async (data: Uint8Array) => {
        chunks.push(new Uint8Array(data));
      },
      close: async () => {
        const merged = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
        let at = 0;
        for (const c of chunks) {
          merged.set(c, at);
          at += c.byteLength;
        }
        this.write(merged);
      },
      abort: async () => {},
    };
  }
  isSameEntry = async () => false;
}
// `OpfsFsSync.isSupported()`: a Worker-like realm (no window/document) whose handles can sync.
(globalThis as { FileSystemFileHandle?: unknown }).FileSystemFileHandle = NativeFile;

type Tree = Map<string, Tree | { bytes: Uint8Array<ArrayBuffer> }>;
/** Per-file: a tree of directories and files. */
function treeRoot(tree: Tree = new Map(), name = ''): FileSystemDirectoryHandle {
  const handle = {
    kind: 'directory',
    name,
    isSameEntry: async () => false,
    async getDirectoryHandle(child: string, options?: { create?: boolean }) {
      let node = tree.get(child);
      if (node && !(node instanceof Map)) throw new DOMException('file', 'TypeMismatchError');
      if (!node) {
        if (!options?.create) throw new DOMException('missing', 'NotFoundError');
        node = new Map();
        tree.set(child, node);
      }
      return treeRoot(node, child);
    },
    async getFileHandle(child: string, options?: { create?: boolean }) {
      let node = tree.get(child);
      if (node instanceof Map) throw new DOMException('dir', 'TypeMismatchError');
      if (!node) {
        if (!options?.create) throw new DOMException('missing', 'NotFoundError');
        node = { bytes: new Uint8Array() };
        tree.set(child, node);
      }
      const file = node;
      return new NativeFile(
        () => file.bytes,
        (bytes) => {
          file.bytes = bytes;
        },
        child,
      );
    },
    async removeEntry(child: string) {
      if (!tree.delete(child)) throw new DOMException('missing', 'NotFoundError');
    },
    async *[Symbol.asyncIterator]() {
      for (const [child, node] of [...tree].sort(([a], [b]) => (a < b ? -1 : 1)))
        yield [
          child,
          node instanceof Map
            ? treeRoot(node, child)
            : new NativeFile(
                () => node.bytes,
                () => {},
                child,
              ),
        ];
    },
  };
  return handle as unknown as FileSystemDirectoryHandle;
}

const CASES = [
  ['nothing pending', () => {}],
  ['a write pending at the path', (fs: OpfsFsSync) => fs.writeFileSync('/d/f', enc('new'))],
  ['a mkdir -p pending above it', (fs: OpfsFsSync) => fs.mkdirSync('/d', { recursive: true })],
] as const;

async function scenario(vfs: Vfs, fsSync: OpfsFsSync, dirty: (fs: OpfsFsSync) => void) {
  fsSync.mkdirSync('/d', { recursive: true });
  fsSync.writeFileSync('/d/f', enc('old'));
  await fsSync.flush();
  dirty(fsSync);
  const reads = [
    vfs.readFileText('/d/f'),
    vfs.stat('/d/f').then((stat) => stat.size),
    vfs.exists('/d/f'),
    vfs.readdir('/d').then((list) => list.map((entry) => entry.name)),
  ];
  fsSync.closeAll();
  return Promise.all(reads.map((read) => read.catch((error: Error) => `REJECT ${error.message}`)));
}

console.log(`node ${process.version}`);
for (const [name, dirty] of CASES) {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const { vfs, fsSync } = await createReplicaPair(replicaRoot(files), {});
  const answers = await scenario(vfs, fsSync, dirty);
  await new Promise((resolve) => setTimeout(resolve, 20)); // the guard goes once the close settles
  const again = await createReplicaPair(replicaRoot(files), {});
  const reopened = await again.vfs.readFileText('/d/f');
  again.fsSync.closeAll();
  console.log(`replica  | ${name}: ${JSON.stringify(answers)}; reopened /d/f=${reopened}`);
}
for (const [name, dirty] of CASES) {
  const root = treeRoot();
  const vfs = new OpfsVfs(root);
  const fsSync = await OpfsFsSync.init(vfs, root);
  const answers = await scenario(vfs, fsSync, dirty);
  await fsSync.flush();
  console.log(
    `per-file | ${name}: ${JSON.stringify(answers)}; after flush /d/f=${await vfs.readFileText('/d/f')}`,
  );
}
