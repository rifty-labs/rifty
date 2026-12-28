import { expect, test } from './fixtures/test.ts';

test('no SW reports a node launch failure on the child before close', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async (root) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        const project = sandbox.project({ root: '/refused' });
        const run = async (source: string) => {
          await project.fs.writeFile('parent.cjs', source);
          const { exitCode, stdout, stderr, error, worker } =
            await project.run('node parent.cjs').completion;
          return { exitCode, stdout, stderr, error, worker };
        };
        await project.fs.writeFile('kept', 'survived');
        const launch = "const child = require('node:child_process').spawn('node',['child.cjs']);";
        return {
          handled: await run(
            `${launch}
          console.log(child.pid, child.exitCode);
          child.on('spawn',()=>console.log('spawn')).on('exit',()=>console.log('exit'));
          child.on('error',e=>console.log(e.name,e.feature));
          child.on('close',(code,signal)=>console.log('close',code,signal,child.exitCode));`,
          ),
          buffered: await run(`
            const { execFile } = require('node:child_process');
            const { promisify } = require('node:util');
            const pending = promisify(execFile)('node', ['child.cjs']);
            pending.child.on('error', () => console.log('error')).on('close', () => console.log('close'));
            pending.catch(e => console.log(e.feature, e.stdout.length, e.stderr.length));
          `),
          shell: await run(`
            const { exec } = require('node:child_process');
            const { promisify } = require('node:util');
            exec('node child.cjs', (e, out, err) => console.log(e.code, err.includes('child_process.spawn.service-worker')));
            promisify(exec)('node child.cjs').catch(e => console.log(e.code, e.stderr.includes('child_process.spawn.service-worker')));
          `),
          unhandled: await run(launch),
          next: (await project.run('cat kept').completion).stdout,
        };
      } finally {
        await sandbox.dispose();
      }
    },
    process.cwd().replaceAll('\\', '/'),
  );
  expect(result.handled).toMatchObject({
    exitCode: 0,
    stdout:
      'undefined null\nNotImplementedError child_process.spawn.service-worker\nclose -38 null -38\n',
  });
  expect(result.unhandled.error).toMatchObject({
    name: 'NotImplementedError',
    feature: 'child_process.spawn.service-worker',
  });
  expect(result.unhandled.stderr).toContain(
    'NotImplementedError: Not implemented: child_process.spawn.service-worker',
  );
  expect(result.unhandled.stderr).toContain("Emitted 'error' event on ChildProcess instance");
  expect(result.unhandled.exitCode).toBeNull();
  expect(result.unhandled.worker).toBe('replaced');
  expect(result.next).toBe('survived');
  expect(result.buffered).toMatchObject({
    exitCode: 0,
    stdout: 'error\nchild_process.spawn.service-worker 0 0\nclose\n',
  });
  expect(result.shell).toMatchObject({ exitCode: 0, stdout: '127 true\n127 true\n' });
});
