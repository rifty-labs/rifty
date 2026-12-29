import type { SandboxCommandRun, ToolchainSandbox } from '../../packages/rifty/src/index.ts';
import { nativeReplicaProbeSource } from './fixtures/native-replica-page.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
const fail = `fs.writeFileSync('made', 'saved');
new (require('node:worker_threads').Worker)('./worker.js', { workerData: new SharedArrayBuffer(4) });`;
const program = `const fs = require('node:fs');
const child = require('node:child_process').fork('./writer.js');
// The engine may still resume a job. Each outward call must stop independently.
globalThis.late = { callbacks: [], wrote: [] };
const late = name => {
  globalThis.late.callbacks.push(name);
  try { console.log('late console'); } catch {}
  try { process.stdout.write('late stdout'); } catch {}
  try { fetch('http://outside.test/late').catch(() => {}); } catch {}
  try {
    fs.appendFileSync('/app/made', name);
    globalThis.late.wrote.push(name);
  } catch {}
};
process.on('SIGINT', () => late('signal'));
require('node:http').createServer((req, res) => { late('served'); res.end(); }).listen(4597, () => {
  child.send('ready');
  child.on('message', () => {
    setTimeout(() => late('timer'), 0);
    fs.stat('.', () => late('fs'));
    setImmediate(() => queueMicrotask(() => late('job')));
    AbortSignal.timeout(250).onabort = () => Promise.resolve().then(() => late('native'));
    ${fail}
  });
});`;

for (const fault of ['quota', 'slow', 'stuck'] as const) {
  test(`no-COI: ${fault} OPFS write at a gap's final flush`, async ({ page }) => {
    test.setTimeout(90_000);
    const requests: string[] = [];
    await page.route('**/late', (route) => {
      requests.push(route.request().url());
      return route.fulfill({ body: 'late' });
    });
    await page.goto('/no-coi-harness.html');
    await page.evaluate(
      async ({ root, fault, replica, program }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = (await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'required', namespace: 'gap-fault' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        })) as ToolchainSandbox;
        const ports: number[][] = [];
        const output: string[] = [];
        sandbox.runtime.on((event) => {
          if (event.type === 'stdout') output.push(event.chunk);
          if (event.type === 'ports') ports.push(event.ports.map((p) => p.port));
        });
        const project = sandbox.project({ root: '/app' });
        await project.fs.writeFile(
          'writer.js',
          `process.on('message', () => {
        require('node:fs').writeFileSync('before', 'child');
        process.send('up');
        setTimeout(() => require('node:fs').writeFileSync('child', 'late'), 250);
      });`,
        );
        await project.fs.writeFile('a.js', program);
        const patch = await sandbox.runtime.eval(`${replica}
        observeNativeReplicaWrites(records => {
          if (!records.some(r => r.path === '/app/made')) return;
          if ('${fault}' === 'quota') throw new DOMException('full', 'QuotaExceededError');
          return new Promise(resolve => { globalThis.releaseWrite = resolve; });
        });`);
        if (!patch.ok) throw new Error(patch.error?.message);
        const run = project.run('node a.js');
        Object.assign(globalThis, { sandbox, ports, run, output });
      },
      {
        root,
        fault,
        replica: nativeReplicaProbeSource,
        program: fault === 'slow' ? program : `const fs = require('node:fs'); ${fail}`,
      },
    );

    if (fault !== 'quota') {
      const [owner] = page.workers();
      if (!owner) throw new Error('no owner Worker');
      await expect
        .poll(() => owner.evaluate(() => typeof Reflect.get(globalThis, 'releaseWrite')), {
          timeout: 15_000,
        })
        .toBe('function');
      // Stop (Ctrl-C) after the failure, while the storage write is still held.
      await page.evaluate(() => {
        void (Reflect.get(globalThis, 'run') as SandboxCommandRun).stop();
      });
      if (fault === 'slow') {
        // ADR-0740: the page keeps 4597's preview for a restart. Its Worker may still be starting.
        // The owner and writer.js share a URL, so keep the original owner's identity.
        const remaining = async () => {
          const workers = page.workers();
          const preview = workers.find((worker) => worker.url().startsWith('blob:'));
          const named = preview && (await preview.evaluate(() => self.name)) === 'rifty preview';
          return workers
            .filter((worker) => !named || worker !== preview)
            .map((worker) => (worker === owner ? 'owner' : worker.url()));
        };
        await expect.poll(remaining).toEqual(['owner']);
        await expect
          .poll(() => page.evaluate(() => Reflect.get(globalThis, 'ports')))
          .toEqual([[4597], []]);
        const late = await owner.evaluate(async () => {
          const { scheduler } = Reflect.get(
            globalThis,
            Symbol.for('rifty.realm.v1'),
          ).browserGlobals;
          await scheduler.postTask(() => {}, { delay: 500 });
          Reflect.get(globalThis, 'releaseWrite')();
          return Reflect.get(globalThis, 'late');
        });
        expect(late.wrote).toEqual([]);
        expect(
          late.callbacks.filter((name: string) => name !== 'job' && name !== 'native'),
        ).toEqual([]);
      }
    }
    const observed = await page.evaluate(async (slow) => {
      const sandbox = Reflect.get(globalThis, 'sandbox') as ToolchainSandbox;
      const result = await (Reflect.get(globalThis, 'run') as SandboxCommandRun).completion;
      const next = await sandbox
        .project({ root: '/app' })
        .run(slow ? 'test ! -e child && cat made before' : 'test ! -e made').completion;
      await sandbox.dispose();
      return { result, next, output: Reflect.get(globalThis, 'output') };
    }, fault === 'slow');
    expect(requests).toEqual([]);
    expect(observed.output.join('')).not.toContain('late');
    expect(observed.result).toMatchObject({
      status: 'failed',
      stdout: '',
      exitCode: null,
      worker: 'replaced',
      effects: { applied: 'yes', persistence: fault === 'slow' ? 'flushed' : 'failed' },
      error: { name: 'NotImplementedError', feature: 'worker_threads.Worker.shared-memory' },
    });
    if (fault === 'slow') {
      expect(observed.next).toMatchObject({ exitCode: 0, stdout: 'savedchild' });
      await expect.poll(() => page.workers().length).toBe(0);
    } else expect(observed.next).toMatchObject({ exitCode: 0, stdout: '' });
  });
}
