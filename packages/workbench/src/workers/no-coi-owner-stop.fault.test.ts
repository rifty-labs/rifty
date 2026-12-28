// The stop over the shipped replica store; only the native OPFS handles are supplied (ADR-0697).
import { untilNoIoRequest as untilQuiet } from '@riftydev/runtime-js/internal';
import { installOpfsFs } from '@riftydev/vfs/internal/opfs';
import { expect, it, vi } from 'vitest';
import { nativeReplica } from './native-replica.test-fixture.ts';
import { createNoCoiInstallContext } from './no-coi-install-context.ts';

it('in its turn only fs answers reach the page and the servers end; past the turn with no fs request the store is sealed, then the guest dies, also one that installs later', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const batches: string[][] = [];
  const root = nativeReplica(async (step) => {
    if (step === 'segment.write') await held;
  }, batches);
  const { fsSync } = await installOpfsFs(root, { layout: 'replica' });
  fsSync.mkdirSync('/a', { recursive: true });
  fsSync.writeFileSync('/a/pending.txt', new Uint8Array([1]));
  const posted: string[] = [];
  vi.stubGlobal('self', { postMessage: (message: { type: string }) => posted.push(message.type) });
  const { ownGuest, stopOwner } = await import('./no-coi-owner-stop.ts');
  const steps: string[] = [];
  // Its death's own last write: the store is sealed ahead of it.
  const dying: unknown[] = [];
  ownGuest({
    stopServing: () => steps.push('serving ends'),
    untilQuiet,
    stopGuest: () => {
      steps.push('dies');
      try {
        fsSync.writeFileSync('/a/dying.txt', new Uint8Array([3]));
      } catch (error) {
        dying.push((error as { code?: unknown }).code);
      }
    },
  });

  // The store the owner passes: its install composition's over the realm's.
  const death = stopOwner(createNoCoiInstallContext().applicationFs);
  expect(steps).toEqual(['serving ends']);
  for (const type of ['toolchain-result', 'stdout', 'toolchain-terminal', 'fs-result'])
    self.postMessage({ type });
  expect(posted).toEqual(['fs-result']);
  // Alive within the turn: what it writes lands.
  fsSync.writeFileSync('/a/turn.txt', new Uint8Array([4]));
  await death;
  expect(steps).toEqual(['serving ends', 'dies']);
  expect(dying).toEqual(['EPERM']);
  expect(() => fsSync.writeFileSync('/a/late.txt', new Uint8Array([2]))).toThrow(
    expect.objectContaining({ code: 'EPERM' }),
  );
  const flushing = fsSync.flush();
  release();
  expect((await flushing).total).toBe(0);
  expect(batches.flat()).toEqual(expect.arrayContaining(['/a/pending.txt', '/a/turn.txt']));
  expect(batches.flat()).not.toContain('/a/late.txt');
  expect(batches.flat()).not.toContain('/a/dying.txt');
  // A program that installs after the death dies as it installs.
  ownGuest({
    stopServing: () => steps.push('later serving'),
    untilQuiet,
    stopGuest: () => steps.push('later'),
  });
  expect(steps).toEqual(['serving ends', 'dies', 'later']);
  vi.unstubAllGlobals();
});

it('a stop ahead of the program seals the store all the same; one that installs in the wait serves nothing and dies with it', async () => {
  vi.resetModules();
  const { installOpfsFs: install } = await import('@riftydev/vfs/internal/opfs');
  const batches: string[][] = [];
  const { fsSync } = await install(
    nativeReplica(async () => {}, batches),
    { layout: 'replica' },
  );
  vi.stubGlobal('self', { postMessage: () => {} });
  const { ownGuest, stopOwner } = await import('./no-coi-owner-stop.ts');
  const { createNoCoiInstallContext: compose } = await import('./no-coi-install-context.ts');
  const death = stopOwner(compose().applicationFs);
  const steps: string[] = [];
  ownGuest({
    stopServing: () => steps.push('serving ends'),
    untilQuiet,
    stopGuest: () => steps.push('dies'),
  });
  expect(steps).toEqual(['serving ends']);
  await death;
  expect(steps).toEqual(['serving ends', 'dies']);
  expect(() => fsSync.writeFileSync('/early.txt', new Uint8Array([1]))).toThrow(
    expect.objectContaining({ code: 'EPERM' }),
  );
  await fsSync.flush();
  expect(batches.flat()).not.toContain('/early.txt');
  vi.unstubAllGlobals();
});
