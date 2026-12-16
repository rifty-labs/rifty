import { nativeReplicaProbeSource } from './fixtures/native-replica-page.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

for (const operation of ['install', 'build', 'locked build'] as const) {
  test(`toolchain ${operation} rejects a reported native persistence failure`, async ({ page }) => {
    await page.goto('/no-coi-harness.html');
    const result = await page.evaluate(
      async ({ root, operation, nativeReplicaProbeSource }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          skipServiceWorker: true,
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          while (!sandbox.runtime.isReady())
            await new Promise((resolve) => setTimeout(resolve, 10));
          await sandbox.fs.writeFile('/fault/package.json', '{"name":"fault","version":"1.0.0"}');
          await sandbox.fs.writeFile(
            '/fault/node_modules/.bin/build',
            "#!/usr/bin/env node\nimport('../build/cli.cjs');\n",
          );
          await sandbox.fs.writeFile(
            '/fault/node_modules/build/cli.cjs',
            `${operation === 'locked build' ? "Object.defineProperty(process, 'arch', {value:'lost',configurable:false});" : ''}
            require('node:fs').writeFileSync('/fault/output.txt', 'built');\n`,
          );
          const injected = await sandbox.runtime.eval(`
          ${nativeReplicaProbeSource}
          observeNativeReplicaWrites(records => {
            if (records.some(record => record.kind === 'file' && record.path === ${JSON.stringify(operation === 'install' ? '/fault/package-lock.json' : '/fault/output.txt')})) {
              throw new DOMException('native quota probe', 'QuotaExceededError');
            }
          });
        `);
          if (!injected.ok) throw new Error('native fault injection failed');
          try {
            if (operation === 'install')
              await sandbox.toolchain.install({ cwd: '/fault', registryUrl: '/npm-registry' });
            else
              await sandbox.toolchain.runBin({
                cwd: '/fault',
                binPath: '/fault/node_modules/.bin/build',
                args: [],
              });
            return { resolved: true, coi: crossOriginIsolated };
          } catch (error) {
            const inspected = error as Error;
            return {
              resolved: false,
              coi: crossOriginIsolated,
              ready: sandbox.runtime.isReady(),
              name: inspected.name,
              message: inspected.message,
            };
          }
        } finally {
          sandbox.dispose();
        }
      },
      { root, operation, nativeReplicaProbeSource },
    );
    expect(result.coi).toBe(false);
    if (operation === 'locked build') expect(result).toMatchObject({ ready: false });
    expect(result).toMatchObject({
      resolved: false,
      message: expect.stringContaining('native quota probe'),
    });
  });
}

for (const mode of ['command', 'runBin'] as const) {
  test(`${mode} keeps a locked global's realm on failed flush so unsaved files remain readable`, async ({
    page,
  }) => {
    await page.goto('/no-coi-harness.html');
    const result = await page.evaluate(
      async ({ root, mode, nativeReplicaProbeSource }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          skipServiceWorker: true,
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          const binPath = '/fault/node_modules/.bin/save';
          await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../../save.cjs');\n");
          await sandbox.fs.writeFile(
            '/fault/save.cjs',
            `Object.defineProperty(globalThis,'locked',{value:1});
          require('node:fs').writeFileSync('/fault/unsaved','kept');`,
          );
          const injected = await sandbox.runtime.eval(`
          ${nativeReplicaProbeSource}
          observeNativeReplicaWrites(records => {
            if (records.some(record => record.path === '/fault/unsaved' && record.kind === 'file')) throw new DOMException('quota probe','QuotaExceededError');
          });
        `);
          if (!injected.ok) throw Error('fault setup failed');
          let error: unknown;
          if (mode === 'command') {
            const done = await sandbox.project({ root: '/fault' }).run('node save.cjs').completion;
            error = done.error?.message;
          } else {
            error = await sandbox.toolchain
              .runBin({ cwd: '/fault', binPath, args: [] })
              .catch((e: Error) => e.message);
          }
          return { error, content: await sandbox.fs.readFile('/fault/unsaved', 'utf8') };
        } finally {
          sandbox.dispose();
        }
      },
      { root, mode, nativeReplicaProbeSource },
    );
    expect(result).toEqual({ error: expect.stringContaining('quota probe'), content: 'kept' });
  });
}
