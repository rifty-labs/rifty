import { abortSignalTimeoutUnheld } from '../browser-unit/fixtures/abort-signal-timeout-unheld.ts';
import { runNodeOracle } from '../browser-unit/fixtures/message-port-ref-cases.ts';
import { expect, test } from './fixtures/test.ts';

test.use({ launchOptions: { args: ['--js-flags=--expose-gc'] } });

// COI twin: tests/browser-unit/abort-signal-timeout-gc.spec.ts.
test('AbortSignal.timeout: held by nothing but the API it was given to, it ends it as in Node', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { stdout, stderr } = await runNodeOracle(abortSignalTimeoutUnheld);
  await page.goto('/no-coi-harness.html');
  const seen = await page.evaluate(
    async ({ root, code }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        await sandbox.fs.writeFile('/p/unheld.cjs', code);
        return await sandbox.project({ root: '/p' }).run('node unheld.cjs').completion;
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), code: abortSignalTimeoutUnheld },
  );
  expect(seen.stdout.split('\n').filter(Boolean), seen.stderr + stderr).toEqual([
    'collected before true',
    ...stdout.split('\n').filter((line: string) => / \w*Error\b/.test(line)),
    'listening on ',
  ]);
});

test('AbortSignal.timeout: a program that ended leaves none of its signals to the next one', async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const seen = await page.evaluate(
    async (root) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        // The realm keeps the global (compat/process.md, "Shared realm across no-COI `node` invocations").
        await sandbox.fs.writeFile(
          '/p/a.cjs',
          `globalThis.refs = [];
for (let i = 0; i < 100; i++) {
  const heard = {};
  const signal = AbortSignal.timeout(400);
  signal.onabort = () => console.log(heard);
  refs.push(new WeakRef(heard), new WeakRef(signal));
}
`,
        );
        await sandbox.fs.writeFile(
          '/p/b.cjs',
          `(async () => {
  for (let i = 0; i < 10; i++) { gc(); await new Promise((resolve) => setTimeout(resolve, 20)); }
  console.log(refs.length, refs.filter((ref) => ref.deref()).length);
})();
`,
        );
        const project = sandbox.project({ root: '/p' });
        const first = await project.run('node a.cjs').completion;
        return [first, await project.run('node b.cjs').completion];
      } finally {
        sandbox.dispose();
      }
    },
    process.cwd().replaceAll('\\', '/'),
  );
  expect(seen.map(({ exitCode, stderr }) => [exitCode, stderr])).toEqual([
    [0, ''],
    [0, ''],
  ]);
  const [made, left] = String(seen[1]?.stdout).split(' ').map(Number);
  expect(made).toBe(200);
  // The engine may still hold the last ones on its stack.
  expect(left).toBeLessThan(20);
});

test('AbortSignal.timeout: one of a child in the same realm ends with the child, as in Node', async ({
  page,
}) => {
  const files = {
    'child.cjs':
      "AbortSignal.timeout(100).onabort = () => require('fs').writeFileSync('late', 'x');",
    'main.cjs': `require('child_process').spawn('node', ['child.cjs']).on('close', (code) =>
  setTimeout(() => console.log(code, require('fs').existsSync('late')), 400));
`,
  };
  await page.goto('/no-coi-harness.html');
  const seen = await page.evaluate(
    async ({ root, files }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        workerUrl: `/@fs${root}/packages/runtime-js/src/worker-entry.ts`,
      });
      try {
        for (const [name, code] of Object.entries(files))
          await sandbox.fs.writeFile(`/p/${name}`, code);
        let out = '';
        return await new Promise<string>((resolve) => {
          sandbox.runtime.on((event: { type: string; chunk?: string }) => {
            if (event.type === 'stdout' || event.type === 'stderr') out += event.chunk;
            if (out.endsWith('\n')) resolve(out);
          });
          void sandbox.runtime.eval("process.chdir('/p'); require('/p/main.cjs');");
        });
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), files },
  );
  expect(seen).toBe('0 false\n');
});
