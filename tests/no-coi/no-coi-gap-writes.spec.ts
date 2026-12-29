import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolchainSandbox } from '../../packages/rifty/src/index.ts';
import { type Page, expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
// Node refuses the worker option or the spawn (empty PATH). rifty refuses the feature.
// Compare what each leaves on disk. The SDK reports the gap separately from Node's status.
const refuse =
  "new (require('node:worker_threads').Worker)('./worker.js', { execArgv: ['--invalid-option'] })";
const cases = {
  entry: 'fail()',
  tick: 'process.nextTick(fail)',
  timer: 'setTimeout(fail, 0)',
  callback: "fs.stat('.', fail)",
  rejection: 'Promise.resolve().then(fail)',
  exit: "process.on('exit', fail)",
  'exit job': "process.on('exit', async () => { await 0; fail(); })",
  spawn: "require('node:child_process').spawn('node', ['worker.js'])",
  child: 'fail()',
};

function files(where: keyof typeof cases) {
  return {
    old: 'old bytes',
    remove: 'gone',
    from: 'renamed',
    kept: 'untouched',
    'a.js': `const fs = require('node:fs');
fs.writeFileSync('made', 'new');
fs.writeFileSync('old', 'overwritten');
fs.unlinkSync('remove');
fs.renameSync('from', 'to');
function fail() { ${refuse}; }
${cases[where]};`,
    'b.js': "require('node:fs').writeFileSync('ran', 'unexpected')",
    'parent.js': `const child = require('node:child_process').spawn(process.execPath, ['a.js']);
child.stderr.resume();
child.on('close', code => {
  const fs = require('node:fs');
  fs.writeFileSync('parent', code + ':' + fs.readFileSync('made', 'utf8'));
});`,
    'read.js': `const fs = require('node:fs');
const files = fs.readdirSync('.').filter(name => !name.endsWith('.js')).sort();
console.log(JSON.stringify(Object.fromEntries(files.map(name => [name, fs.readFileSync(name, 'utf8')]))));`,
  };
}

function oracle(where: keyof typeof cases) {
  const cwd = mkdtempSync(join(tmpdir(), 'gap-writes-'));
  try {
    for (const [name, data] of Object.entries(files(where))) writeFileSync(join(cwd, name), data);
    const run = (name: string) =>
      spawnSync(process.execPath, [name], {
        cwd,
        encoding: 'utf8',
        env: { PATH: '' },
      });
    const first = run(where === 'child' ? 'parent.js' : 'a.js');
    expect(first.status, first.stderr).toBe(where === 'child' ? 0 : 1);
    if (first.status === 0) expect(run('b.js').status).toBe(0);
    else
      expect(first.stderr).toContain(where === 'spawn' ? 'ENOENT' : 'ERR_WORKER_INVALID_EXEC_ARGV');
    return JSON.parse(run('read.js').stdout);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

async function open(page: Page, persistence: 'ephemeral' | 'required', child: boolean) {
  await page.evaluate(
    async ({ root, persistence, child }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        ...(child ? { serviceWorkerUrl: '/sw.js' } : { skipServiceWorker: true }),
        storage: { persistence, namespace: 'gap-writes' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      Object.assign(globalThis, { sandbox });
    },
    { root, persistence, child },
  );
}

async function readProject(page: Page) {
  return page.evaluate(async () => {
    const sandbox = Reflect.get(globalThis, 'sandbox') as ToolchainSandbox;
    const { fs } = sandbox.project({ root: '/app' });
    const files: Record<string, string> = {};
    for (const { name } of await fs.readdir('.')) {
      if (!name.endsWith('.js')) files[name] = await fs.readFile(name, 'utf8');
    }
    await sandbox.dispose();
    return files;
  });
}

for (const persistence of ['ephemeral', 'required'] as const) {
  for (const where of Object.keys(cases) as (keyof typeof cases)[]) {
    test(`no-COI writes before a refused ${where} (${persistence})`, async ({ page }) => {
      const expected = oracle(where);
      await page.goto('/no-coi-harness.html');
      await open(page, persistence, where === 'child');
      const { end, next } = await page.evaluate(
        async ({ input, where }) => {
          const sandbox = Reflect.get(globalThis, 'sandbox') as ToolchainSandbox;
          const project = sandbox.project({ root: '/app' });
          for (const [name, contents] of Object.entries(input))
            await project.fs.writeFile(name, contents);
          const entry = where === 'child' ? 'parent.js' : 'a.js';
          const end = await project.run(`node ${entry} && node b.js`).completion;
          const next = await project.run('node read.js').completion;
          return { end, next };
        },
        { input: files(where), where },
      );
      const disk = await readProject(page);
      if (persistence === 'required') {
        await page.reload();
        await open(page, persistence, where === 'child');
        expect.soft(await readProject(page), 'after reload').toEqual(expected);
      }
      expect.soft(disk, 'project.fs').toEqual(expected);
      expect.soft(next).toMatchObject({ exitCode: 0, stdout: `${JSON.stringify(expected)}\n` });
      expect(end).toMatchObject({
        ...(where === 'child'
          ? { status: 'exited', exitCode: 0, worker: 'retained' }
          : {
              status: 'failed',
              exitCode: null,
              worker: 'replaced',
              error: {
                name: 'NotImplementedError',
                feature:
                  where === 'spawn'
                    ? 'child_process.spawn.service-worker'
                    : 'worker_threads.Worker',
              },
            }),
        effects: { applied: 'yes', persistence: persistence === 'required' ? 'flushed' : 'memory' },
      });
    });
  }
}
