import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Page, expect, test } from '@playwright/test';

/**
 * `child_process-exec.ts` runs a child in its parent's thread: a sandbox without the toolchain loads it
 * with its first child, one with the toolchain never does.
 */
const FILE = /\/child_process-exec\.ts(\?|$)/u;
const root = process.cwd().replaceAll('\\', '/');

const files = {
  'child.cjs': `process.on('message', (message) => console.log('child got', message));
process.on('disconnect', () => console.log('child: disconnect'));
`,
  'plain.cjs': `process.stdin.on('data', (data) => console.log('child read', String(data)));
process.on('exit', () => process.exitCode = 3);
`,
  // All of it in the turn that starts the child: before the file is there.
  'main.cjs': `const { fork, spawn } = require('child_process');
const child = fork('./child.cjs', { silent: true });
let seen = '';
let left = 2;
child.stdout.on('data', (data) => seen += data);
child.stdout.on('end', () => --left || next());
child.on('exit', () => --left || next());
function next() {
  console.log(child.exitCode, seen);
  const killed = spawn('node', ['plain.cjs']);
  killed.kill();
  killed.on('close', (code, signal) => {
    console.log(JSON.stringify([code, signal]));
    const plain = spawn('node', ['plain.cjs']);
    plain.stdin.end('input');
    plain.stdout.on('data', (data) => console.log(String(data).trim()));
    plain.on('close', (code) => {
      console.log(JSON.stringify([code]));
      console.log('end');
    });
  });
}
child.send(1);
child.send({ two: 2 });
child.disconnect();
`,
  'write.cjs': "require('fs').writeFileSync('written', 'by the child');",
  // Its child outlives it, though it has not begun yet.
  'leaves.cjs': `require('child_process').spawn('node', ['write.cjs']).on('spawn', () => {
  console.log('end');
  process.exit(0);
});
`,
  'refused.cjs': `const child = require('child_process').spawn('node', ['plain.cjs']);
let text = '';
child.stdin.on('error', () => {});
child.stdin.write('x');
child.stderr.on('data', (data) => text += data);
child.on('close', (code, signal) => console.log(JSON.stringify([code, signal, text]), 'end'));
`,
};

function inNode(file: string): string {
  const cwd = mkdtempSync(join(tmpdir(), 'rifty-child-file-'));
  try {
    for (const [name, code] of Object.entries(files)) writeFileSync(join(cwd, name), code);
    // Without Playwright's FORCE_COLOR.
    const env = { PATH: process.env.PATH } as NodeJS.ProcessEnv;
    return spawnSync(process.execPath, [file], { cwd, env, encoding: 'utf8' }).stdout;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

/** What `require(file)` prints up to its `end`, in a sandbox without the toolchain. */
function inBareSandbox(page: Page, file: string, written?: string): Promise<string> {
  return page.evaluate(
    async ({ root, files, file, written }) => {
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
        const printed = await new Promise<string>((resolve) => {
          sandbox.runtime.on((event: { type: string; chunk?: string }) => {
            if (event.type === 'stdout' || event.type === 'stderr') out += event.chunk;
            if (out.endsWith('end\n')) resolve(out);
          });
          void sandbox.runtime.eval(`process.chdir('/p'); require('/p/${file}');`);
        });
        if (written === undefined) return printed;
        for (let tries = 0; ; tries++) {
          try {
            return printed + (await sandbox.fs.readFile(`/p/${written}`, 'utf8'));
          } catch (error) {
            if (tries === 50) return printed + String(error);
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        }
      } finally {
        sandbox.dispose();
      }
    },
    { root, files, file, written },
  );
}

function asked(page: Page): string[] {
  const urls: string[] = [];
  page.context().on('request', (request) => {
    if (FILE.test(request.url())) urls.push(request.url());
  });
  return urls;
}

test.beforeEach(async ({ page }) => {
  await page.goto('/no-coi-harness.html');
});

test('a sandbox without the toolchain: what is sent, written and killed before the file is there comes as in Node', async ({
  page,
  browserName,
}) => {
  const requests = asked(page);
  expect(await inBareSandbox(page, 'main.cjs')).toBe(inNode('main.cjs'));
  // Playwright shows a worker's requests on Chromium only.
  if (browserName === 'chromium') expect(requests).toHaveLength(1);
});

test('a sandbox without the toolchain: the first child of a program that exits at once still runs', async ({
  page,
}) => {
  expect(await inBareSandbox(page, 'leaves.cjs', 'written')).toBe('end\nby the child');
});

test('a sandbox without the toolchain whose host does not serve the file: the child ends with 1 and names it', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Playwright routes a worker’s requests on Chromium only');
  await page.context().route(FILE, (route) => route.fulfill({ status: 404, body: 'none' }));
  const [code, signal, text] = JSON.parse(
    (await inBareSandbox(page, 'refused.cjs')).replace(/ end\n$/u, ''),
  );
  expect([code, signal]).toEqual([1, null]);
  expect(text).toContain(
    "child_process: the runtime's file that runs a child in its parent's thread did not load; serve every file of the build beside the worker",
  );
  expect(text).toContain('/child_process-exec.ts\n');
});

test('the toolchain never asks for the file: children run in Workers', async ({ page }) => {
  const requests = asked(page);
  const outcome = await page.evaluate(
    async ({ root, files }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          registryUrl: '/npm-registry',
        },
      });
      try {
        const project = sandbox.project({ root: '/p' });
        for (const [name, code] of Object.entries(files)) await project.fs.writeFile(name, code);
        return await project.run('node main.cjs').completion;
      } finally {
        sandbox.dispose();
      }
    },
    { root, files },
  );
  expect(outcome).toMatchObject({ exitCode: 0, stdout: inNode('main.cjs'), stderr: '' });
  expect(requests).toEqual([]);
});
