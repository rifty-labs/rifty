/**
 * A disk silent past the report time (ADR-0358) beside the open Scratch project: its answer to an edit
 * stays an error, the project stays open. The real catalog over the real replica store.
 */
import { resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it, vi } from 'vitest';
import { definePlaygroundProject } from '../workbench/internal/playground-project-definition.ts';
import { DISK_ANSWER_TIMEOUT_MS, diskAnswer } from './playground-catalog-tree.ts';
import {
  type Acquire,
  REPORT_MS,
  definition,
  disk,
  failed,
  scratchOwner,
  scratchPage,
  text,
} from './scratch-on-disk.test-fixture.ts';

afterEach(() => {
  resetSyncMirror();
  vi.unstubAllGlobals();
});

// The held write's own answer, or that of one behind it.
const silent = /persistence failure.*(did not settle|blocked behind timed out)/;
const CLOSED = 'Playground project authority is closed';

it('keeps the project open when the first edit meets a silent disk, and saves it later', async () => {
  const files = disk();
  const one = await scratchPage(files, REPORT_MS);
  files.pause();
  await expect(one.edit(one.main, 'first\n')).rejects.toThrow(silent);
  // Still silent: the same answer, not another one.
  await expect(one.edit(one.main, 'second\n')).rejects.toThrow(silent);
  expect(one.catalog.snapshot().scratch?.dirty).toBe(false);
  files.resume();
  await one.fsSync.fence();
  await one.edit(one.main, 'third\n');
  expect(one.catalog.snapshot().scratch?.dirty).toBe(true);
  expect(await failed(one.fsSync)).toBe(0);
  await one.leave();

  const two = await scratchPage(files);
  expect(text(two.authority, two.main)).toBe('third\n');
  expect(two.catalog.snapshot()).toEqual(one.catalog.snapshot());
  await two.leave();
});

it('opens the project again after an edit met a silent disk', async () => {
  const files = disk();
  const one = await scratchPage(files, REPORT_MS);
  files.pause();
  await expect(one.edit(one.main, 'first\n')).rejects.toThrow(silent);
  await one.project.close();
  files.resume();
  await one.fsSync.fence();
  const again = await one.owner.openProject(definition);
  expect(text(one.authority, one.main)).toBe('first\n');
  expect(one.catalog.snapshot().scratch?.dirty).toBe(false);
  await again.close();
  await one.leave();

  const two = await scratchPage(files);
  expect(text(two.authority, two.main)).toBe('first\n');
  await two.leave();
});

it('closes the project when the disk, silent at first, then refuses', async () => {
  const files = disk();
  const one = await scratchPage(files, REPORT_MS);
  files.pause();
  await expect(one.edit(one.main, 'first\n')).rejects.toThrow(silent);
  files.limit(0);
  files.resume();
  await one.fsSync.fence();
  await expect(one.edit(one.main, 'second\n')).rejects.toThrow(/no room on the disk/);
  await expect(one.edit(one.main, 'third\n')).rejects.toThrow(CLOSED);
  one.fsSync.closeAll();
});

it('closes the project at once when the disk refuses, as before', async () => {
  const files = disk();
  const one = await scratchPage(files);
  files.limit(0);
  await expect(one.edit(one.main, 'first\n')).rejects.toThrow(/no room on the disk/);
  await expect(one.edit(one.main, 'second\n')).rejects.toThrow(CLOSED);
  one.fsSync.closeAll();
});

const instant = definePlaygroundProject(
  {
    kind: 'vite',
    id: 'scratch',
    starterId: 'instant',
    templateId: 'vite-template-v1',
    files: { '/package.json': '{}\n', '/src/main.ts': 'seed\n' },
    devDependencies: {},
    port: 5173,
    firstMaterialization: {
      kind: 'snapshot',
      snapshot: {
        snapshotId: `sha256:${'a'.repeat(64)}`,
        assetUrl: '/snapshots/vite.json',
        templateId: 'vite-template-v1',
      },
    },
  },
  { apiBaseUrl: 'https://play.invalid/app/', clientUrl: 'https://play.invalid/app/index.html' },
);
/** The package owner's order: the stamps' rollback is valid only until its operation ends. */
const overStamps =
  (within: () => void): Acquire =>
  ({ projectRoot, snapshotAdmission }, { stamps, plan }) => {
    if (snapshotAdmission === undefined || snapshotAdmission.mode === 'saved')
      return Promise.resolve(plan);
    return stamps.withRollback([projectRoot], (reconcile) =>
      snapshotAdmission.transaction(async () => {
        within();
        return plan;
      }, reconcile),
    );
  };

it('opens from a snapshot after the first opening met a silent disk', async () => {
  const files = disk();
  let first = true;
  const one = await scratchOwner(
    files,
    REPORT_MS,
    instant,
    overStamps(() => {
      if (first) files.pause();
      first = false;
    }),
  );
  let ended = false;
  const opening = one.owner.openProject(instant).finally(() => {
    ended = true;
  });
  const refused = expect(opening).rejects.toThrow(silent);
  await vi.waitFor(async () => expect(await failed(one.fsSync)).toBeGreaterThan(0), {
    timeout: 5_000,
  });
  expect(ended).toBe(false);
  files.resume();
  await refused;
  const project = await one.owner.openProject(instant);
  expect(text(one.authority, `${project.projectRoot}/src/main.ts`)).toBe('seed\n');
  await project.close();
  await one.leave();
});

it('closes when the disk refuses the rollback of an opening from a snapshot', async () => {
  const files = disk();
  const one = await scratchOwner(files, REPORT_MS, instant, overStamps(files.pause));
  const refused = expect(one.owner.openProject(instant)).rejects.toThrow(silent);
  await vi.waitFor(async () => expect(await failed(one.fsSync)).toBeGreaterThan(0), {
    timeout: 5_000,
  });
  files.limit(0);
  files.resume();
  await refused;
  await expect(one.owner.openProject(instant)).rejects.toThrow(CLOSED);
  one.fsSync.closeAll();
});

// The documented bound at its value, on the supplied clock. A real late answer is above.
it('waits for a disk that never answers twenty seconds', async () => {
  vi.useFakeTimers();
  try {
    expect(DISK_ANSWER_TIMEOUT_MS).toBe(20_000);
    let ended = false;
    void diskAnswer({ fence: () => new Promise(() => {}) }).then(() => {
      ended = true;
    });
    await vi.advanceTimersByTimeAsync(19_999);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ended).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
