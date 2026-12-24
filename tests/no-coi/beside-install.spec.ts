import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { FILES, holdMs } from '../browser-unit/fixtures/beside-install.ts';
import { expect, test } from './fixtures/test.ts';

/** The no-COI half of `tests/browser-unit/beside-install.spec.ts`. */
test('no-COI: a server answers and writes files while its npm install downloads', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  let letGo!: () => void;
  const { downloading } = await holdMs(
    page,
    new Promise<void>((resolve) => {
      letGo = resolve;
    }),
  );
  await page.goto('/no-coi-harness.html');
  const opened = await page.evaluateHandle(
    async ({ root, origin, files }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { namespace: 'beside-install', persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          registryUrl: '/npm-registry',
          registryOrigin: origin,
        },
      });
      const project = sandbox.project({ root: '/app' });
      for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
      const server = project.run('node server.cjs own say');
      // Its files cannot be read from here before it ends.
      const said = { rounds: 0 };
      server.onOutput(({ chunk }: { chunk: string }) => {
        said.rounds += chunk.split('.').length - 1;
      });
      return { sandbox, said, completion: server.completion };
    },
    { root: process.cwd(), origin: new URL(registryUpstream({})).origin, files: FILES },
  );
  const rounds = () => opened.evaluate(({ said }) => said.rounds);
  try {
    await downloading;
    const before = await rounds();
    await expect.poll(rounds).toBeGreaterThan(before + 5);
    letGo();
    const ended = await opened.evaluate(({ completion }) => completion);
    expect(ended).toMatchObject({ status: 'exited', exitCode: 0, stderr: '' });
    expect(ended.stdout).toMatch(/^\.+installed 3600000\n\.*$/);
  } finally {
    letGo();
    await opened.evaluate(({ sandbox }) => sandbox.dispose());
  }
});
