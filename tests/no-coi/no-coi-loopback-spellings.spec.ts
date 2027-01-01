import { loopbackSpellings, spellingsAnswer } from '../fixtures/loopback-spellings.ts';
import { loopbackWitness } from '../loopback-witness.ts';
import { expect, test } from './fixtures/test.ts';

// No-COI project command: the twin of browser-unit/loopback-spellings.
test('no-COI: every spelling of loopback is the project, or nowhere as in Node: none reaches the machine', async ({
  page,
  context,
}) => {
  test.setTimeout(180_000);
  const witness = await loopbackWitness(context);
  const root = process.cwd().replaceAll('\\', '/');
  try {
    await page.goto('/no-coi-harness.html');
    const observed = await page.evaluate(
      async ({ root, files, line }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          toolchain: {
            registryUrl: '/npm-registry',
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          for (const [path, body] of Object.entries(files))
            await sandbox.fs.writeFile(`/app/${path}`, body);
          const { exitCode, stdout } = await sandbox.project({ root: '/app' }).run(line).completion;
          return { exitCode, stdout };
        } finally {
          sandbox.dispose();
        }
      },
      { root, files: loopbackSpellings.files, line: `node --no-warnings main.cjs ${witness.port}` },
    );
    expect(spellingsAnswer(observed.stdout, witness)).toEqual(
      spellingsAnswer(loopbackSpellings.node),
    );
    expect(observed.exitCode).toBe(0);
  } finally {
    witness.close();
  }
});
