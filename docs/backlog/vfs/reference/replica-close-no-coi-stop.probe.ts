// The no-COI owner's stop (ADR-0697) seals the store by `closeAll()`; its one ReplicaVfs reader is the
// installer's skip (InstallMirrorVfs over `native`). For `../replica-close-rejects-reads-behind-a-pending-op.md`.
// A vitest file of the workbench package (its fixture and aliases). From the repository root:
//   cp docs/backlog/vfs/reference/replica-close-no-coi-stop.probe.ts packages/workbench/src/workers/e02-stop.probe.test.ts
//   pnpm exec vitest run packages/workbench/src/workers/e02-stop.probe.test.ts; rm packages/workbench/src/workers/e02-stop.probe.test.ts
import { hasIoRequest, untilNoIoRequest as untilQuiet } from '@riftydev/runtime-js/internal';
import { OpfsFsSync } from '@riftydev/vfs';
import { installOpfsFs } from '@riftydev/vfs/internal/opfs';
import { expect, it, vi } from 'vitest';
import { nativeReplica } from './native-replica.test-fixture.ts';
import { createNoCoiInstallContext } from './no-coi-install-context.ts';

it('E02 at the no-COI stop: the installer reads the replica only with nothing pending at or above', async () => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  const { fsSync } = await installOpfsFs(
    nativeReplica(async () => {}),
    { layout: 'replica' },
  );
  fsSync.mkdirSync('/p/d', { recursive: true });
  fsSync.writeFileSync('/p/d/clean', bytes('same'));
  fsSync.mkdirSync('/q', { recursive: true });
  fsSync.writeFileSync('/q/dirty', bytes('old'));
  await fsSync.flush();
  const barriers: string[] = [];
  const readBarrier = OpfsFsSync.prototype.readBarrier;
  vi.spyOn(OpfsFsSync.prototype, 'readBarrier').mockImplementation(function (
    this: OpfsFsSync,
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
    untilQuiet,
    isQuiet: () => !hasIoRequest(),
    stopGuest: () => {},
  });
  fsSync.writeFileSync('/q/dirty', bytes('new')); // pending at the path
  fsSync.mkdirSync('/q/under', { recursive: true }); // pending at /q/under (and /q)
  const settle = (p: Promise<unknown>) =>
    p.then(
      () => 'ok',
      (error: { code?: string; message: string }) => `${error.code ?? ''} ${error.message}`,
    );
  const calls = {
    cleanSkip: settle(installerVfs.writeFile('/p/d/clean', bytes('same'))),
    dirtyWrite: settle(installerVfs.writeFile('/q/dirty', bytes('new2'))),
    cleanMkdir: settle(installerVfs.mkdir('/p/d', { recursive: true })),
    dirtyMkdir: settle(installerVfs.mkdir('/q/under', { recursive: true })),
  };
  // The seal in this very turn: the nearest a read can be to it.
  fsSync.closeAll();
  await stopOwner(context.applicationFs, 1000);
  const out = Object.fromEntries(
    await Promise.all(Object.entries(calls).map(async ([k, v]) => [k, await v] as const)),
  );
  console.log('E02 stop barriers', JSON.stringify(barriers));
  console.log('E02 stop installer', JSON.stringify(out));
  expect(barriers).toEqual(['/p/d/clean: none', '/p/d: none']);
  expect(out).toEqual({ cleanSkip: 'ok', dirtyWrite: 'ok', cleanMkdir: 'ok', dirtyMkdir: 'ok' });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
