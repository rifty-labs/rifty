/**
 * #634: a host stops a turn without waiting for a held `sandbox.fs` / `project.fs` op and without
 * terminating the Worker. Abort rejects the caller at once; the op completes in the Worker, and the
 * same sandbox keeps working (ADR-0418, 2026-12-20). The flush is held on the real OPFS write.
 */
import { nativeReplicaProbeSource } from './fixtures/native-replica-page.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

test('abort during a held flush returns control; the op lands and the sandbox stays usable', async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const value = await page.evaluate(
    async ({ root, nativeReplicaProbeSource }) => {
      const sdk = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const kind = (error: unknown) => Reflect.get(sdk, 'sandboxErrorKind')?.(error);
      const sandbox = await sdk.createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        storage: { persistence: 'required', namespace: 'kit-fs-abort' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      const channel = new BroadcastChannel('kit-fs-abort');
      const entered = () =>
        new Promise<void>((resolve) => {
          channel.onmessage = (event) => {
            if (event.data === 'entered') resolve();
          };
        });
      const release = () => channel.postMessage('release');
      const arm = async () => {
        const armed = await sandbox.runtime.eval('globalThis.kitHold = true');
        if (!armed.ok) throw new Error('arm failed');
      };
      const outcome = (promise: Promise<unknown>) =>
        promise.then(
          (v: unknown) => ({ value: v }),
          (error: Error & { code?: string; cause?: unknown }) => ({
            name: error.name,
            code: error.code,
            cause: error.cause instanceof Error ? error.cause.message : error.cause,
            kind: kind(error),
          }),
        );
      try {
        const project = sandbox.project({ root: '/hold' });
        await project.fs.writeFile('gone.txt', 'to remove');
        // The next segment write waits for the page's release, once per arm.
        const held = await sandbox.runtime.eval(`${nativeReplicaProbeSource}
const kitChannel = new BroadcastChannel('kit-fs-abort');
let kitRelease = () => {};
kitChannel.onmessage = (event) => { if (event.data === 'release') kitRelease(); };
observeNativeReplicaWrites(async () => {
  if (!globalThis.kitHold) return;
  globalThis.kitHold = false;
  const released = new Promise((resolve) => { kitRelease = resolve; });
  kitChannel.postMessage('entered');
  await released;
});`);
        if (!held.ok) throw new Error('hold install failed');

        // sandbox.fs: the write is applied in memory, its flush held.
        await arm();
        const raw = new AbortController();
        const rawEntered = entered();
        const writing = sandbox.fs.writeFile('/hold/a.txt', 'A', { signal: raw.signal });
        await rawEntered;
        raw.abort(new Error('turn stopped'));
        const rawAbort = await outcome(writing);
        const appliedWhileHeld = await sandbox.fs.readFile('/hold/a.txt', 'utf8');
        release();

        // project.fs: the op keeps the busy slot until it really ends.
        await arm();
        const scoped = new AbortController();
        const projectEntered = entered();
        const removing = project.fs.rm('gone.txt', { signal: scoped.signal });
        await projectEntered;
        scoped.abort(new Error('turn stopped'));
        const projectAbort = await outcome(removing);
        const rightAfter = await outcome(project.fs.readdir('.'));
        release();
        let listing: unknown;
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const next = await outcome(project.fs.readdir('.'));
          if (!('kind' in next) || next.kind !== 'busy') {
            listing = next;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const flushed = await sandbox.fs.flush();

        // Another realm's AbortSignal (an iframe's) is a real one: the held write rejects at once.
        await arm();
        const frame = document.createElement('iframe');
        document.body.append(frame);
        const Foreign = (
          frame.contentWindow as unknown as { AbortController: typeof AbortController }
        ).AbortController;
        const foreign = new Foreign();
        const foreignEntered = entered();
        const foreignWriting = sandbox.fs.writeFile('/hold/b.txt', 'B', { signal: foreign.signal });
        await foreignEntered;
        foreign.abort(new Error('turn stopped'));
        const foreignAbort = await outcome(foreignWriting);
        release();
        frame.remove();
        await sandbox.fs.flush();

        await project.fs.writeFile('after.txt', 'still usable');
        return {
          foreignInstance: foreign.signal instanceof AbortSignal,
          foreignAbort,
          rawAbort,
          appliedWhileHeld,
          projectAbort,
          rightAfter: (rightAfter as { kind?: unknown }).kind,
          listing,
          flushed,
          after: await project.fs.readFile('after.txt', 'utf8'),
          raw: await sandbox.fs.readFile('/hold/a.txt', 'utf8'),
          ready: sandbox.runtime.isReady(),
        };
      } finally {
        channel.close();
        sandbox.dispose();
      }
    },
    { root, nativeReplicaProbeSource },
  );
  const abort = {
    name: 'AbortError',
    code: 'ABORT_ERR',
    cause: 'turn stopped',
    kind: undefined,
  };
  expect(value).toEqual({
    rawAbort: abort,
    appliedWhileHeld: 'A',
    projectAbort: abort,
    rightAfter: 'busy',
    listing: {
      value: [expect.objectContaining({ name: 'a.txt' })],
    },
    flushed: { applied: 'yes', persistence: 'flushed' },
    foreignInstance: false,
    foreignAbort: abort,
    after: 'still usable',
    raw: 'A',
    ready: true,
  });
});
