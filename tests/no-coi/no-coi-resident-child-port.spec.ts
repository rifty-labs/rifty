import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ToolchainSandbox } from '../../packages/rifty/src/index.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { type Page, expect, test } from './fixtures/test.ts';

// `toolchain.startBin` of a program whose port a process of its own opens: `next dev`, `nuxt dev`.

const PORT = 5195;
const program = new URL('./fixtures/child-port.mjs', import.meta.url);

/** Waits for the server, has it replaced where asked, ends it. */
const client = async ([base, how]: readonly [string, string]) => {
  const text = (path: string) =>
    fetch(base + path).then(
      async (response) => (response.ok ? await response.text() : 'nobody'),
      () => 'nobody',
    );
  const until = async (name: string) => {
    let seen = await text('');
    while (seen !== name) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      seen = await text('');
    }
    return seen;
  };
  const seen = [await until('first')];
  if (how === 'fork') {
    await text('again');
    seen.push(await until('second'));
  }
  await text('end');
  return seen;
};

async function inNode(page: Page, port: number, how: string) {
  const running = spawn(process.execPath, [fileURLToPath(program), String(port), how]);
  const exited = once(running, 'close');
  try {
    // Any document of this origin: the program has none of its own until it listens.
    await page.route(`http://localhost:${port}/page`, (route) => route.fulfill({ body: '' }));
    await page.goto(`http://localhost:${port}/page`);
    const seen = await page.evaluate(client, [`http://localhost:${port}/`, how] as const);
    const [exitCode] = await exited;
    return { seen, exitCode };
  } finally {
    running.kill('SIGKILL');
  }
}

for (const [at, how] of ['fork', 'deep', 'search', 'own', 'vite'].entries())
  test(`no-COI: startBin serves the port a process of the program opens, as Node: ${how}`, async ({
    page,
  }) => {
    const node = await inNode(page, 5230 + at, how);
    await page.goto('/no-coi-harness.html');
    const rifty = await page.evaluate(
      async ({ root, source, port, how, client }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = (await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        })) as ToolchainSandbox;
        try {
          const binPath = '/app/node_modules/.bin/dev';
          await sandbox.fs.writeFile('/app/dev.mjs', source);
          await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../../dev.mjs');\n");
          const exited = new Promise<number | undefined>((resolve) => {
            sandbox.runtime.on((event) => event.type === 'exit' && resolve(event.exitCode));
          });
          const { previewUrl } = await sandbox.toolchain.startBin({
            cwd: '/app',
            binPath,
            args: [String(port), how],
            port,
          });
          // It listens when the call returns.
          const first = await fetch(previewUrl).then((response) => response.text());
          const look = new Function(`return ${client}`)() as (
            input: readonly [string, string],
          ) => Promise<string[]>;
          const seen = await look([previewUrl, how]);
          return { first, seen, exitCode: await exited };
        } finally {
          sandbox.dispose();
        }
      },
      {
        root: process.cwd().replaceAll('\\', '/'),
        source: readFileSync(program, 'utf8'),
        port: PORT,
        how,
        client: String(client),
      },
    );
    expect(rifty).toEqual({ first: 'first', ...node });
  });

test('no-COI: startBin does not take the port of another program', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const seen = await page.evaluate(
    async ({ root, source, port }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = (await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      })) as ToolchainSandbox;
      try {
        const binPath = '/app/node_modules/.bin/dev';
        await sandbox.fs.writeFile('/app/dev.mjs', source);
        await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../../dev.mjs');\n");
        // The page's own program has the port, by a child too.
        const other = await sandbox.runtime.eval(
          `const { get } = process.getBuiltinModule('http');
           process.getBuiltinModule('child_process').fork('/app/dev.mjs', ['${port}', 'serve']);
           new Promise((resolve) => {
             const ask = () => get('http://localhost:${port}/', resolve).on('error', () => setTimeout(ask, 50));
             ask();
           }).then(({ statusCode }) => statusCode)`,
        );
        const start = (args: string[]) =>
          sandbox.toolchain
            .startBin({ cwd: '/app', binPath, args, port, startupTimeoutMs: 5_000 })
            .then(
              () => 'started',
              (error: Error) => error.message,
            );
        return { other, start: await start([String(port + 1), 'fork']) };
      } finally {
        sandbox.dispose();
      }
    },
    {
      root: process.cwd().replaceAll('\\', '/'),
      source: readFileSync(program, 'utf8'),
      port: PORT,
    },
  );
  expect(seen.other).toMatchObject({ ok: true });
  expect(seen.start).toBe(
    `resident bin did not listen on port ${PORT} within 5000ms (it listens on ${PORT + 1}); startBin's startupTimeoutMs gives it longer`,
  );
});

test('no-COI: a program that closes its server as it listens ends as in Node, not as a foreign port', async ({
  page,
}) => {
  const node = spawn(process.execPath, [fileURLToPath(program), '5249', 'nothing']);
  const [exitCode] = await once(node, 'close');
  await page.goto('/no-coi-harness.html');
  const error = await page.evaluate(
    async ({ root, source, port }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = (await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      })) as ToolchainSandbox;
      try {
        const binPath = '/app/node_modules/.bin/dev';
        await sandbox.fs.writeFile('/app/dev.mjs', source);
        await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../../dev.mjs');\n");
        return await sandbox.toolchain
          .startBin({ cwd: '/app', binPath, args: [String(port), 'nothing'], port })
          .then(
            () => null,
            ({ name, exitCode }: Error & { exitCode?: number }) => ({ name, exitCode }),
          );
      } finally {
        sandbox.dispose();
      }
    },
    {
      root: process.cwd().replaceAll('\\', '/'),
      source: readFileSync(program, 'utf8'),
      port: PORT,
    },
  );
  expect(error).toEqual({ name: 'SandboxResidentExitError', exitCode });
});

test('no-COI: startBin of real `next dev --webpack` shows its page', async ({ page }) => {
  test.setTimeout(240_000);
  const manifest = readFileSync(
    new URL('../registry-locks/bu-next-image/package.json', import.meta.url),
    'utf8',
  );
  await page.goto('/no-coi-harness.html');
  const seen = await page.evaluate(
    async ({ root, port, files }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = (await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          registryUrl: '/npm-registry',
        },
      })) as ToolchainSandbox;
      try {
        // Next keeps its cache in it; a sandbox does not open with one yet.
        await sandbox.fs.mkdir('/tmp', { recursive: true });
        for (const [path, body] of Object.entries(files))
          await sandbox.fs.writeFile(`/app/${path}`, body);
        const project = sandbox.project({ root: '/app' });
        const { exitCode, stderr } = await project.run('npm install --ignore-scripts').completion;
        if (exitCode !== 0) return `install: ${stderr}`;
        const { previewUrl } = await sandbox.toolchain.startBin({
          cwd: '/app',
          binPath: '/app/node_modules/.bin/dev',
          args: ['dev', '--webpack', '-p', String(port)],
          port,
        });
        const response = await fetch(previewUrl);
        return [response.status, /<p>[^<]*<\/p>/.exec(await response.text())?.[0]];
      } finally {
        sandbox.dispose();
      }
    },
    {
      root: process.cwd().replaceAll('\\', '/'),
      port: PORT,
      files: {
        'package.json': manifest,
        ...registryLockFile('package-lock.json', 'bu-next-image'),
        'app/layout.js': 'export default ({ children }) => <html><body>{children}</body></html>;\n',
        'app/page.js': 'export default () => <p>{`next ${process.version}`}</p>;\n',
        'node_modules/.bin/dev': "#!/usr/bin/env node\nimport('../../next.cjs');\n",
        // Next downloads this package itself, past `npm install`; the variable is its own tests'.
        'next.cjs': `process.env.NEXT_TEST_WASM_DIR = 'node_modules/@next/swc-wasm-nodejs';
process.env.NEXT_TELEMETRY_DISABLED = '1';
require('./node_modules/next/dist/bin/next');
`,
      },
    },
  );
  expect(seen).toEqual([200, '<p>next v24.16.0</p>']);
});
