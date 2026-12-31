# Reopening a replica with a damaged segment: probe, 2026-12-31

For `../replica-one-damaged-segment-loses-project.md` and
`../replica-damage-found-reopen-before-next-write.md`. Real `OpfsReplicaStore` + `OpfsFsSync`; native
OPFS is a map of files. Save the script as `probe.mts` outside the repository, then:
`node --experimental-transform-types --no-warnings probe.mts <repository root>`.

```ts
// Commit refused in the HEAD window -> reopen with no further write. Landed HEAD against the prior HEAD put back.
const unreadable = new WeakSet<Blob>();
const nativeRead = Blob.prototype.arrayBuffer;
Blob.prototype.arrayBuffer = function () {
  return unreadable.has(this)
    ? Promise.reject(new DOMException('native-read-denied', 'NotReadableError'))
    : nativeRead.call(this);
};
const src = `${process.argv[2]}/packages/vfs/src`;
const { OpfsReplicaStore } = await import(`${src}/opfs-replica-store.ts`);
const { OpfsFsSync } = await import(`${src}/opfs-sync.ts`);
const KB = 1024, MB = 1024 * KB;
type Files = Map<string, Uint8Array<ArrayBuffer>>;
interface Disk { room: number; refused: number; bad?: string; badOnce?: boolean; atHead?: () => Promise<void> }
function nativeOpfs(files: Files, disk: Disk) {
  class NativeFile {
    name: string;
    constructor(name: string) { this.name = name; }
    async getFile() {
      const file = new File([files.get(this.name) ?? new Uint8Array()], this.name);
      if (this.name !== disk.bad) return file;
      const slice = file.slice.bind(file);
      file.slice = (...range) => {
        const part = slice(...range);
        if (part.size >= KB) { unreadable.add(part); if (disk.badOnce) disk.bad = undefined; }
        return part;
      };
      if (!disk.badOnce) unreadable.add(file);
      return file;
    }
    async createSyncAccessHandle() { return { close() {} }; }
    async createWritable() {
      let next = new Uint8Array();
      return {
        write: async (b: Uint8Array) => { next = new Uint8Array(b); },
        close: async () => {
          if (this.name === 'HEAD') await disk.atHead?.();
          if (next.length > disk.room) { disk.refused++; throw new DOMException('no-room', 'QuotaExceededError'); }
          files.set(this.name, next);
        },
        abort: async () => {},
      };
    }
  }
  (globalThis as any).FileSystemFileHandle = NativeFile;
  const directory: any = {
    getDirectoryHandle: async () => directory,
    async *[Symbol.asyncIterator]() { yield ['.rifty-replica-v1', directory]; },
    async getFileHandle(name: string, o?: { create?: boolean }) {
      if (!files.has(name) && !o?.create) throw new DOMException('missing', 'NotFoundError');
      return new NativeFile(name);
    },
    removeEntry: async (name: string) => files.delete(name),
  };
  return directory;
}
const no = () => Promise.reject(new Error('unused'));
async function mount(files: Files, disk: Disk) {
  const { store, images } = await OpfsReplicaStore.open(nativeOpfs(files, disk));
  const fs = new OpfsFsSync(nativeOpfs(files, disk), { readFile: no, writeFile: no, rm: no } as any, { replica: store, initialImage: images });
  return { fs, store };
}
async function reopen(files: Files, disk: Disk) {
  try {
    const { fs, store } = await mount(new Map(files), { ...disk, atHead: undefined, room: Infinity });
    const first = (p: string) => (fs.existsSync(p) ? fs.readFileBytesSync(p)[0] : 'absent');
    const out = { opens: true, issue: store.layoutIssue?.kind ?? null, dep: first('/dep'), other: first('/other'), final: first('/final') };
    fs.closeAll();
    return out;
  } catch (e: any) { return { opens: false, error: `${e.name}: ${e.message}` }; }
}
for (const refusedTree of [false, true])
  for (const damage of ['emptied', 'one-byte', 'missing', 'unreadable', 'read-failed-once']) {
    const files: Files = new Map(); const disk: Disk = { room: Infinity, refused: 0 };
    const { fs, store } = await mount(files, disk);
    fs.writeFileSync('/dep', new Uint8Array(512 * KB).fill(1)); await fs.flush();
    const seed = `segment-${JSON.parse(new TextDecoder().decode(files.get('HEAD'))).segments[0]}.bin`;
    fs.writeFileSync('/other', Uint8Array.of(9)); await fs.flush(); // another file, in another segment
    if (refusedTree) {
      fs.writeFileSync('/big', new Uint8Array(4 * MB).fill(2)); await fs.flush();
      fs.writeFileSync('/big', Uint8Array.of(3)); await fs.flush();
      disk.room = 64 * KB;
    }
    const bytes = files.get(seed)!;
    if (damage === 'emptied') files.set(seed, new Uint8Array(bytes.length));
    if (damage === 'one-byte') { const c = bytes.slice(); c[c.length - 100]! ^= 255; files.set(seed, c); }
    if (damage === 'missing') files.delete(seed);
    if (damage === 'unreadable' || damage === 'read-failed-once') { disk.bad = seed; disk.badOnce = damage === 'read-failed-once'; }
    const prior = files.get('HEAD')!;
    let read: unknown;
    disk.atHead = async () => { disk.atHead = undefined; read = await store.readFile('/dep').then(() => 'ok', (e: Error) => e.name); };
    fs.writeFileSync('/final', Uint8Array.of(4));
    const total = (await fs.flush()).total;
    const headReplaced = files.get('HEAD') !== prior;
    const landed = await reopen(files, disk);
    const priorHead = await reopen(new Map(files).set('HEAD', prior), disk);
    fs.closeAll();
    console.log(JSON.stringify({ damage, refusedTree, read, total, headReplaced }));
    console.log('   landed HEAD:', JSON.stringify(landed));
    console.log('   prior HEAD: ', JSON.stringify(priorHead));
  }
// No append in flight: a read finds the damage, then flush, close, reopen.
{
  const files: Files = new Map(); const disk: Disk = { room: Infinity, refused: 0 };
  const { fs, store } = await mount(files, disk);
  fs.writeFileSync('/dep', new Uint8Array(512 * KB).fill(1)); await fs.flush();
  const seed = [...files.keys()].find((n) => n.startsWith('segment-'))!;
  files.set(seed, new Uint8Array(files.get(seed)!.length));
  const read = await store.readFile('/dep').then(() => 'ok', (e: Error) => e.name);
  const total = (await fs.flush()).total;
  const live = fs.readFileBytesSync('/dep')[0];
  fs.closeAll(); await new Promise((r) => setTimeout(r, 300));
  console.log(JSON.stringify({ idle: true, read, total, live }));
  console.log('   reopen after close:', JSON.stringify(await reopen(files, disk)));
}
```

Output (first line: the commit it ran on and Node):

```
HEAD a28055439356f289cb9b08aa69e9928829eeae48, node v24.16.0
{"damage":"emptied","refusedTree":false,"read":"ReplicaCorruptionError","total":1,"headReplaced":true}
   landed HEAD: {"opens":true,"issue":"corrupt","dep":"absent","other":"absent","final":"absent"}
   prior HEAD:  {"opens":true,"issue":"corrupt","dep":"absent","other":"absent","final":"absent"}
{"damage":"one-byte","refusedTree":false,"read":"VfsError","total":1,"headReplaced":true}
   landed HEAD: {"opens":true,"issue":"corrupt","dep":"absent","other":"absent","final":"absent"}
   prior HEAD:  {"opens":true,"issue":"corrupt","dep":"absent","other":"absent","final":"absent"}
{"damage":"missing","refusedTree":false,"read":"NotFoundError","total":1,"headReplaced":true}
   landed HEAD: {"opens":true,"issue":"corrupt","dep":"absent","other":"absent","final":"absent"}
   prior HEAD:  {"opens":true,"issue":"corrupt","dep":"absent","other":"absent","final":"absent"}
{"damage":"unreadable","refusedTree":false,"read":"NotReadableError","total":1,"headReplaced":true}
   landed HEAD: {"opens":false,"error":"OpfsPreloadError: OPFS persisted tree preload failed: native-read-denied"}
   prior HEAD:  {"opens":false,"error":"OpfsPreloadError: OPFS persisted tree preload failed: native-read-denied"}
{"damage":"read-failed-once","refusedTree":false,"read":"NotReadableError","total":1,"headReplaced":true}
   landed HEAD: {"opens":true,"issue":null,"dep":1,"other":9,"final":4}
   prior HEAD:  {"opens":true,"issue":null,"dep":1,"other":9,"final":"absent"}
{"damage":"emptied","refusedTree":true,"read":"ReplicaCorruptionError","total":1,"headReplaced":true}
   landed HEAD: {"opens":true,"issue":"corrupt","dep":"absent","other":"absent","final":"absent"}
   prior HEAD:  {"opens":true,"issue":"corrupt","dep":"absent","other":"absent","final":"absent"}
{"damage":"one-byte","refusedTree":true,"read":"VfsError","total":1,"headReplaced":true}
   landed HEAD: {"opens":true,"issue":"corrupt","dep":"absent","other":"absent","final":"absent"}
   prior HEAD:  {"opens":true,"issue":"corrupt","dep":"absent","other":"absent","final":"absent"}
{"damage":"missing","refusedTree":true,"read":"NotFoundError","total":1,"headReplaced":true}
   landed HEAD: {"opens":true,"issue":"corrupt","dep":"absent","other":"absent","final":"absent"}
   prior HEAD:  {"opens":true,"issue":"corrupt","dep":"absent","other":"absent","final":"absent"}
{"damage":"unreadable","refusedTree":true,"read":"NotReadableError","total":1,"headReplaced":true}
   landed HEAD: {"opens":false,"error":"OpfsPreloadError: OPFS persisted tree preload failed: native-read-denied"}
   prior HEAD:  {"opens":false,"error":"OpfsPreloadError: OPFS persisted tree preload failed: native-read-denied"}
{"damage":"read-failed-once","refusedTree":true,"read":"NotReadableError","total":1,"headReplaced":true}
   landed HEAD: {"opens":true,"issue":null,"dep":1,"other":9,"final":4}
   prior HEAD:  {"opens":true,"issue":null,"dep":1,"other":9,"final":"absent"}
{"idle":true,"read":"ReplicaCorruptionError","total":0,"live":1}
   reopen after close: {"opens":true,"issue":"corrupt","dep":"absent","other":"absent","final":"absent"}
```
