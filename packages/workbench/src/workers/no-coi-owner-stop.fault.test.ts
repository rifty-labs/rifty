// The stop over the shipped replica store; only the native OPFS handles are supplied (ADR-0697).
import { installOpfsFs } from '@riftydev/vfs/internal/opfs';
import { expect, it, vi } from 'vitest';
import { nativeReplica } from './native-replica.test-fixture.ts';
import { createNoCoiInstallContext } from './no-coi-install-context.ts';

it('in one turn: only fs answers reach the page, the store takes no new write while its pending ones land, the guest dies now or as it installs', async () => {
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
  const died: string[] = [];
  ownGuest({ stopGuest: () => died.push('installed') });

  // The store the owner passes: its install composition's over the realm's.
  stopOwner(createNoCoiInstallContext().applicationFs);
  expect(died).toEqual(['installed']);
  for (const type of ['toolchain-result', 'stdout', 'toolchain-terminal', 'fs-result'])
    self.postMessage({ type });
  expect(posted).toEqual(['fs-result']);
  expect(() => fsSync.writeFileSync('/a/late.txt', new Uint8Array([2]))).toThrow(
    expect.objectContaining({ code: 'EPERM' }),
  );
  const flushing = fsSync.flush();
  release();
  expect((await flushing).total).toBe(0);
  expect(batches.flat()).toContain('/a/pending.txt');
  expect(batches.flat()).not.toContain('/a/late.txt');
  // A program that installs after the stop dies as it installs.
  ownGuest({ stopGuest: () => died.push('later') });
  expect(died).toEqual(['installed', 'later']);
  vi.unstubAllGlobals();
});
