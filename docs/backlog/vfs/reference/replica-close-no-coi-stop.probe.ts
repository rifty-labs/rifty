// The no-COI owner's stop (ADR-0697) seals the store by `closeAll()`; its one reader of the replica is the
// installer's skip (InstallMirrorVfs over `native`, a LinkResolvingVfs over ReplicaVfs): by direct paths
// and through links. For `../replica-close-rejects-reads-behind-a-pending-op.md`.
// A vitest file of the workbench package (its fixture and aliases). From the repository root:
//   cp docs/backlog/vfs/reference/replica-close-no-coi-stop.probe.ts packages/workbench/src/workers/e02-stop.probe.test.ts
//   pnpm exec vitest run packages/workbench/src/workers/e02-stop.probe.test.ts; rm packages/workbench/src/workers/e02-stop.probe.test.ts
import { afterEach, expect, it, vi } from 'vitest';

const bytes = (text: string) => new TextEncoder().encode(text);
const settle = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (error: { code?: string; message: string }) => `${error.code ?? ''} ${error.message}`,
  );
const all = async (calls: Record<string, Promise<string>>) =>
  Object.fromEntries(
    await Promise.all(Object.entries(calls).map(async ([name, call]) => [name, await call])),
  );

/** The owner's composition over a fresh replica, all modules new: a realm stops once. */
async function realm() {
  vi.resetModules();
  const { hasIoRequest, untilNoIoRequest } = await import('@riftydev/runtime-js/internal');
  const { OpfsFsSync } = await import('@riftydev/vfs');
  const { asyncVfs } = await import('@riftydev/vfs/internal');
  const { installOpfsFs } = await import('@riftydev/vfs/internal/opfs');
  const { nativeReplica } = await import('./native-replica.test-fixture.ts');
  const { createNoCoiInstallContext } = await import('./no-coi-install-context.ts');
  const { fsSync } = await installOpfsFs(
    nativeReplica(async () => {}),
    { layout: 'replica' },
  );
  const embedder = asyncVfs();
  if (!embedder) throw new Error('no async view');
  fsSync.mkdirSync('/p/d', { recursive: true });
  fsSync.writeFileSync('/p/d/clean', bytes('same'));
  fsSync.mkdirSync('/q', { recursive: true });
  fsSync.writeFileSync('/q/dirty', bytes('old'));
  fsSync.mkdirSync('/t/dir', { recursive: true });
  fsSync.writeFileSync('/t/file', bytes('same'));
  fsSync.symlinkSync('/t/file', '/p/file-link');
  fsSync.symlinkSync('/t/dir', '/p/dir-link');
  await fsSync.flush();
  const barriers: string[] = [];
  const readBarrier = OpfsFsSync.prototype.readBarrier;
  vi.spyOn(OpfsFsSync.prototype, 'readBarrier').mockImplementation(function (
    this: InstanceType<typeof OpfsFsSync>,
    path,
    children,
  ) {
    const barrier = readBarrier.call(this, path, children);
    barriers.push(`${path}: ${barrier ? 'waits' : 'none'}`);
    return barrier;
  });
  vi.stubGlobal('self', { postMessage: () => {} });
  const context = createNoCoiInstallContext();
  const { installerVfs } = await context.installClaims(() => import('./no-coi-install-claims.ts'));
  const { ownGuest, stopOwner } = await import('./no-coi-owner-stop.ts');
  ownGuest({
    stopServing: () => {},
    untilQuiet: untilNoIoRequest,
    isQuiet: () => !hasIoRequest(),
    stopGuest: () => {},
  });
  const stop = () => stopOwner(context.applicationFs, 1000);
  return { fsSync, embedder, installerVfs, barriers, stop };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const CLOSED = 'EPERM OPFS replica is closed';

it('direct paths: the installer reads only with nothing pending at or above', async () => {
  const { fsSync, installerVfs, barriers, stop } = await realm();
  fsSync.writeFileSync('/q/dirty', bytes('new')); // pending at the path
  fsSync.mkdirSync('/q/under', { recursive: true }); // pending at /q/under (and /q)
  const calls = {
    cleanSkip: settle(installerVfs.writeFile('/p/d/clean', bytes('same'))),
    dirtyWrite: settle(installerVfs.writeFile('/q/dirty', bytes('new2'))),
    cleanMkdir: settle(installerVfs.mkdir('/p/d', { recursive: true })),
    dirtyMkdir: settle(installerVfs.mkdir('/q/under', { recursive: true })),
  };
  // The seal in this very turn: the nearest a read can be to it.
  fsSync.closeAll();
  await stop();
  const out = await all(calls);
  console.log('E02 direct', JSON.stringify({ barriers, out }));
  expect(barriers).toEqual(['/p/d/clean: none', '/p/d: none']);
  expect(out).toEqual({ cleanSkip: 'ok', dirtyWrite: 'ok', cleanMkdir: 'ok', dirtyMkdir: 'ok' });
});

for (const stopped of [false, true])
  it(`links, an op pending at the target, ${stopped ? 'stopOwner' : 'no stop'}`, async () => {
    const { fsSync, installerVfs, barriers, stop } = await realm();
    fsSync.writeFileSync('/t/file', bytes('same'));
    fsSync.mkdirSync('/t/dir', { recursive: true });
    const clean = ['/p/file-link', '/p/dir-link', '/t/file', '/t/dir'].map(
      (path) => `${path}: ${fsSync.isPersistenceClean(path)}`,
    );
    const calls = {
      write: settle(installerVfs.writeFile('/p/file-link', bytes('same'))),
      mkdir: settle(installerVfs.mkdir('/p/dir-link', { recursive: true })),
    };
    if (stopped) await stop();
    const out = await all(calls);
    const later = await settle(installerVfs.writeFile('/p/new', bytes('x')));
    console.log(`E02 links stop=${stopped}`, JSON.stringify({ clean, barriers, out, later }));
    expect(barriers.filter((line) => line.endsWith('waits')).sort()).toEqual([
      '/t/dir: waits',
      '/t/file: waits',
    ]);
    const answer = stopped ? CLOSED : 'ok';
    expect({ ...out, later }).toEqual({ write: answer, mkdir: answer, later: answer });
  });

it('an embedder reads through a link, nothing pending, closeAll() in the same turn', async () => {
  const { fsSync, embedder, barriers } = await realm();
  const calls = {
    direct: settle(embedder.readFile('/t/file')),
    readFile: settle(embedder.readFile('/p/file-link')),
    stat: settle(embedder.stat('/p/dir-link')),
  };
  fsSync.closeAll();
  const out = await all(calls);
  console.log('E02 embedder', JSON.stringify({ barriers, out }));
  expect(barriers.filter((line) => line.endsWith('waits'))).toEqual([]);
  expect(out).toEqual({ direct: 'ok', readFile: CLOSED, stat: CLOSED });
});
