/// <reference lib="webworker" />
/**
 * The Worker of `replica-close-stop-browser.probe.ts`: the stock toolchain Worker from sources, with taps —
 * what the realm posts after the stop, its unhandled rejections, the installer's write to `at` and the
 * replica read under it. At that write everything before it is saved, `pending` gets an op and the native
 * disk is held until 300 ms past the stop.
 */
declare const self: DedicatedWorkerGlobalScope;
const params = new URL(import.meta.url).searchParams;
const log = new BroadcastChannel(`e02:${params.get('id')}`);
const t0 = performance.now();
/** `restart()` opens the next one by the same URL. */
const worker = crypto.randomUUID();
let stopAt = -1;
const say = (kind: string, detail: unknown) =>
  log.postMessage({
    worker,
    kind,
    detail,
    at: Math.round(performance.now() - t0),
    afterStop: stopAt >= 0,
  });
const realPost = self.postMessage.bind(self);
self.postMessage = ((m: unknown, t?: Transferable[]) => {
  if (stopAt >= 0) say('post', JSON.stringify(m)?.slice(0, 300));
  return realPost(m, t as Transferable[]);
}) as typeof self.postMessage;
const host = globalThis.setTimeout;
let release = () => {};
let ready: Promise<void> | undefined;
self.addEventListener('message', ({ data }) => {
  if (data?.type === 'fs' && data.request.op === 'stop') {
    stopAt = performance.now();
    say('stop', null);
    host(() => {
      say('disk released', null);
      release();
    }, 300);
  }
});
self.addEventListener('unhandledrejection', (e) => say('unhandledrejection', String(e.reason)));
self.addEventListener('error', (e) => say('error', e.message));
const files = FileSystemFileHandle.prototype;
const nativeWritable = files.createWritable;
/** With `later`: the first commit's two files (segment, HEAD) go at the release, the next commit 400 ms after. */
let opens = 0;
let begun = () => {};
files.createWritable = async function (...args) {
  if (ready) {
    const nth = ++opens;
    begun();
    await ready;
    if (params.get('later') && nth > 2) await new Promise<void>((r) => host(r, 400));
  }
  return Reflect.apply(nativeWritable, this, args);
};
const { InstallMirrorVfs } = await import(
  '../../../packages/workbench/src/glue/install-mirror-vfs.ts'
);
const { OpfsFsSync } = await import('../../../packages/vfs/src/opfs-sync.ts');
const close = OpfsFsSync.prototype.closeAll;
OpfsFsSync.prototype.closeAll = function () {
  say('closeAll', null);
  return close.call(this);
};
const barrier = OpfsFsSync.prototype.readBarrier;
OpfsFsSync.prototype.readBarrier = function (p, c) {
  const b = barrier.call(this, p, c);
  if (armed) say('barrier', `${p}: ${b ? 'waits' : 'none'}`);
  return b;
};
let armed = false;
const write = InstallMirrorVfs.prototype.writeFile;
InstallMirrorVfs.prototype.writeFile = function (path, data) {
  if (armed || params.get('at') !== path) return write.call(this, path, data);
  armed = true;
  // The OPFS store itself: the realm's own view is guarded.
  const store = (this as unknown as { raw: InstanceType<typeof OpfsFsSync> }).raw;
  return (async () => {
    // A moment of the install with everything before it saved; then the op a write to the target leaves.
    await store.flush();
    const pending = params.get('pending');
    if (pending) store.writeFileSync(pending, new TextEncoder().encode('{}'));
    ready = new Promise((r) => {
      release = r;
    });
    say('clean', `${path}: ${store.isPersistenceClean(path)}`);
    const { native } = this as unknown as { native: { readFile(p: string): Promise<Uint8Array> } };
    const read = native.readFile;
    native.readFile = function (p) {
      const answer = read.call(this, p);
      answer.then(
        () => say('native read', `${p} ok`),
        (e) => say('native read', `${p} ${e.code} ${e.message}`),
      );
      return answer;
    };
    const done = write.call(this, path, data);
    done.then(
      () => say('installer writeFile', 'ok'),
      (e) => say('installer writeFile', `${e.code} ${e.message}`),
    );
    // An op after the read's barrier: the last flush waits for it, the Worker lives on past the refusal.
    const first = new Promise<void>((r) => {
      begun = r;
    });
    if (params.get('later')) await first; // the first commit has taken its ops: this one goes with the next
    if (params.get('later')) store.writeFileSync('/real/later', new TextEncoder().encode('later'));
    if (params.get('leak')) done.catch(() => void Promise.reject(new Error('e02 control leak')));
    say('inflight', path);
    return done;
  })();
};
// `?source`: the modules tapped above, not the published build (published-dev-workers-plugin.ts).
const entry = new URL(
  '../../../packages/workbench/src/workers/no-coi-toolchain-worker.ts?source',
  import.meta.url,
).href;
await import(/* @vite-ignore */ entry);
