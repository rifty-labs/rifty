import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import type * as PublicWorkbench from '../../apps/playground/src/browser-unit/workbench-playground-entry.ts';
import type * as HostAssets from '../../apps/playground/src/browser-unit/workbench-vite-host-assets.ts';
import { gotoHarness } from './fixtures.ts';
import type { bakeApplicationPackage } from './fixtures/snapshot-application-package.ts';

type Snapshot = { readonly persisted: number; readonly total: number };

/** Progress in drains: one per owner flush, its `total` fixed and its `persisted` rising
 * (ADR-0359); a drain starts after a terminal step or on another `total`. A health
 * publication repeating the current step is not a step. */
function drains(events: readonly Snapshot[]): Snapshot[][] {
  const out: Snapshot[][] = [];
  for (const event of events) {
    const drain = out.at(-1);
    const last = drain?.at(-1);
    if (last?.persisted === event.persisted && last.total === event.total) continue;
    if (
      drain === undefined ||
      last === undefined ||
      last.persisted === last.total ||
      last.total !== event.total ||
      event.persisted < last.persisted
    )
      out.push([event]);
    else drain.push(event);
  }
  return out;
}

for (const { legacy, scale } of [
  { legacy: false, scale: false },
  { legacy: true, scale: false },
  { legacy: false, scale: true },
])
  test(`public Workbench reports actual first-open persistence and clears it at settlement${legacy ? ' with legacy layout notice' : ''}${scale ? ' over a 48 MiB payload' : ''}`, async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const fixture = scale ? 'snapshot-scale-payload.ts' : 'snapshot-application-package.ts';
    const snapshot = JSON.parse(
      execFileSync(
        process.execPath,
        ['--import', 'tsx', fileURLToPath(new URL(`./fixtures/${fixture}`, import.meta.url))],
        { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
      ),
    ) as Pick<
      Awaited<ReturnType<typeof bakeApplicationPackage>>,
      'archive' | 'snapshotId' | 'manifestText'
    >;
    await page.route('**/pr323-snapshot.tar.gz', (route) =>
      route.fulfill({ body: Buffer.from(snapshot.archive), contentType: 'application/gzip' }),
    );
    await gotoHarness(page);
    const result = await page.evaluate(
      async ({ snapshot, legacy }) => {
        const sdkUrl = '/src/browser-unit/workbench-playground-entry.ts';
        const assetsUrl = '/src/browser-unit/workbench-vite-host-assets.ts';
        const sdk = (await import(/* @vite-ignore */ sdkUrl)) as typeof PublicWorkbench;
        const { workbenchViteHostAssets: assets } = (await import(
          /* @vite-ignore */ assetsUrl
        )) as typeof HostAssets;
        const namespace = `pr323-progress-${crypto.randomUUID()}`;
        if (legacy) {
          let root = await (await navigator.storage.getDirectory()).getDirectoryHandle(namespace, {
            create: true,
          });
          for (const part of ['.rifty', 'workbench', 'v1'])
            root = await root.getDirectoryHandle(part, { create: true });
          const writer = await (
            await root.getFileHandle('old.txt', { create: true })
          ).createWritable();
          await writer.write('legacy');
          await writer.close();
        }
        const workbench = await sdk.openPlaygroundWorkbench({
          deployment: { ...assets, serviceWorker: { url: '/sw.js', scope: '/' } },
          packageAcquisition: { registryUrl: '/npm-registry' },
          storage: { persistence: 'required', namespace },
        });
        const files: Record<string, string> = {
          '/package.json': snapshot.manifestText,
          '/main.cjs': "console.log('opened');",
        };
        for (let i = 0; i < 100; i++) files[`/src/${Math.floor(i / 10)}/${i}.txt`] = `file ${i}`;
        const events: Array<{ projectId: string; persisted: number; total: number }> = [];
        let resolved = false;
        let prematureCompletion = false;
        const unsubscribe = workbench.health.subscribe((health) => {
          const progress = (
            health as unknown as {
              projectOpen?: {
                projectId: string;
                persistence?: { persisted: number; total: number };
              };
            }
          ).projectOpen;
          if (progress?.persistence) {
            prematureCompletion ||= resolved;
            events.push({ projectId: progress.projectId, ...progress.persistence });
          }
        });
        try {
          const definition = workbench.playground.define({
            kind: 'node-cli',
            id: 'scratch',
            starterId: 'progress',
            templateId: 'opfs-ms',
            entryPath: '/main.cjs',
            files,
            firstMaterialization: {
              kind: 'snapshot',
              snapshot: {
                snapshotId: snapshot.snapshotId,
                templateId: 'opfs-ms',
                assetUrl: '/pr323-snapshot.tar.gz',
              },
            },
          });
          await workbench.playground.catalog.createScratch({ definition });
          const project = await workbench.openProject(definition);
          resolved = true;
          const settled = workbench.health.snapshot();
          const file = await project.files.readFile('/src/9/99.txt');
          await project.close();
          return {
            events,
            settled,
            prematureCompletion,
            file: new TextDecoder().decode(file.bytes),
          };
        } finally {
          unsubscribe();
          await workbench.close();
        }
      },
      { snapshot, legacy },
    );
    if (legacy)
      expect(result.settled.issues.some((issue) => issue.scope === 'storage-layout')).toBe(true);
    expect(result.file).toBe('file 99');
    expect(result.events.length).toBeGreaterThan(0);
    const steps = drains(result.events);
    // Every drain ends clean.
    for (const drain of steps) expect(drain.at(-1)?.persisted).toBe(drain.at(-1)?.total);
    // The payload leaves in one batch (past the 16 MiB cap, or 100 ms after the batch before it);
    // the open's writes after it gather behind its commit, so the flush awaiting both reports it
    // before its terminal step (ADR-0643). physical: observed the batch settling 185 ms+ after
    // that flush registers, 330–380 ms after the payload, margin 2.1× (linux-x64 WSL2, 7 runs at
    // load average 2–4, 2026-12-25).
    if (scale)
      expect(steps.some((drain) => drain.some(({ persisted, total }) => persisted < total))).toBe(
        true,
      );
    expect(
      result.events.every(
        ({ projectId, persisted, total }) =>
          projectId === 'scratch' && persisted >= 0 && persisted <= total,
      ),
    ).toBe(true);
    expect(result.settled).not.toHaveProperty('projectOpen');
    expect(result.prematureCompletion).toBe(false);
  });
