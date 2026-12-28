import { expect, test } from './fixtures/test.ts';

const coiPort = Number(process.env.RIFTY_NO_COI_ORACLE_PORT ?? 5412);

// The lane's Worker is the published build (`published-dev-workers-plugin.ts`), its children too: were
// it the sources, every spec would stay green.
for (const coi of [false, true])
  test(`a sandbox of this lane and its child process run the published Worker${coi ? ', COI host' : ''}`, async ({
    page,
  }) => {
    await page.goto(coi ? `http://localhost:${coiPort}/unit-harness.html` : '/no-coi-harness.html');
    const urls = await page.evaluate(
      async (root) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          // A program has no `location`; its realm keeps the Worker's.
          await sandbox.fs.writeFile(
            '/app/where.cjs',
            "console.log(globalThis[Symbol.for('rifty.realm.v1')].browserGlobals.location.href);",
          );
          await sandbox.fs.writeFile(
            '/app/both.cjs',
            "require('./where.cjs'); require('child_process').fork('./where.cjs');",
          );
          return (await sandbox.project({ root: '/app' }).run('node both.cjs').completion).stdout;
        } finally {
          sandbox.dispose();
        }
      },
      process.cwd().replaceAll('\\', '/'),
    );
    expect(urls).toMatch(/^(?:\S+\/published-workers\/no-coi-toolchain-worker\S*\.js\n){2}$/u);
  });
