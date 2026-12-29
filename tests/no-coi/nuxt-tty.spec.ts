import { readFileSync } from 'node:fs';
import { registryLockFile } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

// Node v24.16.0 with pipes and a fresh HOME: std-env's isMinimal skips the prompt.
test('Nuxt telemetry on pipes leaves consent unchanged', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  const files = {
    'package.json': readFileSync(
      new URL('../registry-locks/e2e-nuxt-consent/package.json', import.meta.url),
      'utf8',
    ),
    ...registryLockFile('package-lock.json', 'e2e-nuxt-consent'),
  };
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, files }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        storage: { persistence: 'ephemeral' },
        toolchain: {
          registryUrl: '/npm-registry',
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        const project = sandbox.project({ root: '/app' });
        for (const [path, data] of Object.entries(files)) await project.fs.writeFile(path, data);
        const run = (line: string) => project.run(line).completion;
        const install = await run('npm install');
        if (install.exitCode) throw new Error(install.stderr);
        const consent = await run(
          'node node_modules/@nuxt/telemetry/bin/nuxt-telemetry.mjs consent --global',
        );
        const check = await run(
          `node -e "console.log(require('fs').existsSync(require('os').homedir()+'/.nuxtrc'));try{require('tty').WriteStream(0)}catch(e){console.log(e.feature)}"`,
        );
        return { consent, check };
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd(), files },
  );
  expect(result.consent.exitCode, result.consent.stderr).toBe(0);
  expect(result.consent.stdout).toContain('Nuxt telemetry is enabled on your machine.');
  expect(result.consent.stdout + result.consent.stderr).not.toContain(
    'interested in participating',
  );
  expect(result.check).toMatchObject({ exitCode: 0, stdout: 'false\ntty.WriteStream\n' });
});
