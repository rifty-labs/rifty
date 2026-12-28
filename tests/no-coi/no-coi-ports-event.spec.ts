import { readFileSync } from 'node:fs';
import type { ToolchainSandbox } from '../../packages/rifty/src/index.ts';
import { httpsSite } from '../https-site.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { nativeReplicaProbeSource } from './fixtures/native-replica-page.ts';
import { type Page, expect, test } from './fixtures/test.ts';

// ADR-0706: the page hears which ports its programs have open, once each has a preview.

test.use({ ignoreHTTPSErrors: true });

const PORT = 5240;
const program = readFileSync(new URL('./fixtures/ports.mjs', import.meta.url), 'utf8');

type Told = readonly [ports: string, answers: readonly string[]];
interface Seen {
  readonly sandbox: ToolchainSandbox;
  /** Each `ports` and `exit` in order; a port's first answer is asked for in the handler itself. */
  readonly told: Promise<Told>[];
  /** Resolves with the next event not awaited yet. */
  next(): Promise<Told>;
}

async function open(page: Page, origin = '', namespace?: string): Promise<void> {
  await page.goto(`${origin}/no-coi-harness.html`);
  await page.evaluate(
    async ({ root, program, namespace }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = (await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage:
          namespace === undefined
            ? { persistence: 'ephemeral' }
            : { namespace, persistence: 'required' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          registryUrl: '/npm-registry',
        },
      })) as ToolchainSandbox;
      const told: Promise<Told>[] = [];
      let taken = 0;
      let more = () => {};
      const push = (event: Promise<Told>) => {
        told.push(event);
        more();
      };
      sandbox.runtime.on((event) => {
        if (event.type === 'exit') push(Promise.resolve([`exit ${event.reason}`, []]));
        if (event.type !== 'ports') return;
        const answers = event.ports.map(({ previewUrl }) =>
          fetch(previewUrl).then((response) => response.text()),
        );
        const ports = event.ports.map(({ port }) => port).join(' ');
        push(Promise.all(answers).then((texts) => [ports, texts]));
      });
      const next = async () => {
        while (told.length <= taken)
          await new Promise<void>((resolve) => {
            more = resolve;
          });
        return told[taken++] as Promise<Told>;
      };
      await sandbox.fs.writeFile('/app/ports.mjs', program);
      await sandbox.fs.writeFile(
        '/app/node_modules/.bin/ports',
        "#!/usr/bin/env node\nimport('../../ports.mjs');\n",
      );
      Object.assign(globalThis, { seen: { sandbox, told, next } satisfies Seen });
    },
    { root: process.cwd().replaceAll('\\', '/'), program, namespace },
  );
}

test("no-COI: a command's ports, a process's too, are told with a preview that works", async ({
  page,
}) => {
  await open(page);
  const { free, events, left } = await page.evaluate(async (port) => {
    const { sandbox, told, next } = Reflect.get(globalThis, 'seen') as Seen;
    try {
      const run = sandbox.project({ root: '/app' }).run(`node ports.mjs ${port}`);
      const events = [await next()];
      const ask = (what: string) =>
        fetch(`/preview/${port}/${what}`).then((response) => response.text());
      await ask('fork');
      events.push(await next());
      await ask('probe');
      const free = await ask('free');
      events.push(await next());
      await ask('shut');
      events.push(await next());
      await ask('kill');
      events.push(await next());
      await ask('again');
      events.push(await next(), await next());
      await ask('end');
      await run.completion;
      events.push(await next());
      return { free, events, left: told.length - events.length };
    } finally {
      sandbox.dispose();
    }
  }, PORT);
  const both = `${PORT} ${PORT + 1}`;
  expect(events).toEqual([
    [`${PORT}`, ['main']],
    [both, ['main', 'child']],
    [`${both} ${free}`, ['main', 'child', 'free']],
    [both, ['main', 'child']],
    [`${PORT}`, ['main']],
    // It closed its port and opened it again.
    ['', []],
    [`${PORT}`, ['main']],
    ['', []],
  ]);
  expect(left).toBe(0);
});

test('no-COI: a port is told once the Service Worker knows it, also behind the messages of the page', async ({
  page,
}) => {
  await open(page);
  const answers = await page.evaluate(async () => {
    const { sandbox } = Reflect.get(globalThis, 'seen') as Seen;
    const asked = new Map<number, Promise<string>>();
    let all = () => {};
    const told = new Promise<void>((resolve) => {
      all = resolve;
    });
    sandbox.runtime.on((event) => {
      if (event.type !== 'ports') return;
      for (const { port, previewUrl } of event.ports) {
        if (asked.has(port) || asked.size === 30) continue;
        const answer = fetch(`${previewUrl}next`).then((response) => response.text());
        asked.set(port, answer);
        // The next port is named behind these; a request goes to the Service Worker past them.
        for (let i = 0; i < 3000; i += 1)
          navigator.serviceWorker.controller?.postMessage({ own: i });
        void answer.then((text) => {
          if (text !== 'ok' || port === 6129) all();
        });
      }
    });
    await sandbox.fs.writeFile(
      '/app/chain.mjs',
      `import http from 'node:http';
const open = (port) => http.createServer((req, res) => {
  res.end('ok');
  if (req.url === '/next') open(port + 1);
}).listen(port);
open(6100);`,
    );
    sandbox
      .project({ root: '/app' })
      .run('node chain.mjs')
      .completion.catch(() => {});
    await told;
    const texts = await Promise.all(asked.values());
    sandbox.dispose();
    return texts;
  });
  expect(answers.filter((answer) => answer !== 'ok')).toEqual([]);
  expect(answers.length).toBe(30);
});

test('no-COI: no port is told after its Worker: restart, stopResident, the end, dispose', async ({
  page,
}) => {
  await open(page);
  const events = await page.evaluate(async (port) => {
    const { sandbox, told, next } = Reflect.get(globalThis, 'seen') as Seen;
    const start = () =>
      sandbox.toolchain.startBin({
        cwd: '/app',
        binPath: '/app/node_modules/.bin/ports',
        args: [String(port)],
        port,
      });
    const events: Told[] = [];
    const take = async (count: number) => {
      for (let i = 0; i < count; i += 1) events.push(await next());
    };
    await start();
    await take(1);
    await sandbox.restart({ preview: { src: '' } });
    await take(3);
    await sandbox.stopResident();
    await take(2);
    const { previewUrl } = await start();
    await take(1);
    await fetch(`${previewUrl}end`).catch(() => {});
    await take(2);
    await sandbox.restart({ preview: { src: '' } });
    await take(2);
    sandbox.dispose();
    await take(1);
    return [...events, told.length - events.length];
  }, PORT + 5);
  const up = [`${PORT + 5}`, ['main']];
  const none = ['', []];
  const reset = ['exit reset', []];
  expect(events).toEqual([
    up,
    ...[none, reset, up],
    ...[none, reset],
    up,
    ...[none, ['exit exited', []]],
    ...[reset, up],
    none,
    0,
  ]);
});

test('no-COI: after a restart, also of a program that crashed, its new ports are told once and the old are gone', async ({
  page,
}) => {
  await open(page);
  const { events, left, urls } = await page.evaluate(async (port) => {
    const { sandbox, told, next } = Reflect.get(globalThis, 'seen') as Seen;
    const events: Told[] = [];
    const take = async (count: number) => {
      for (let i = 0; i < count; i += 1) events.push(await next());
    };
    const get = (at: number | string) =>
      fetch(typeof at === 'string' ? at : `/preview/${at}/`).then(
        async (response) => (response.ok ? await response.text() : response.status),
        () => 'failed',
      );
    // The child's port is of the old Worker alone: the program opens it when it is asked to.
    const both = async () => {
      await get(`/preview/${port}/fork`);
      await take(1);
    };
    await sandbox.toolchain.startBin({
      cwd: '/app',
      binPath: '/app/node_modules/.bin/ports',
      args: [String(port)],
      port,
    });
    await take(1);
    await both();
    const preview = { src: '' };
    const urls: unknown[] = [];
    await sandbox.restart({ preview });
    await take(3);
    urls.push(preview.src, await get(preview.src), await get(port + 1));
    await both();
    await get(`/preview/${port}/crash`);
    await take(2);
    urls.push(await get(port), await get(port + 1));
    await sandbox.restart({ preview });
    await take(2);
    urls.push(preview.src, await get(preview.src), await get(port + 1));
    await both();
    // Told in order: anything told twice would be before these two.
    await sandbox.stopResident();
    await take(2);
    const left = told.length - events.length;
    await sandbox.dispose();
    return { events, left, urls };
  }, PORT + 10);
  const [port, child] = [PORT + 10, PORT + 11];
  const up = [[`${port}`, ['main']]];
  const both = [[`${port} ${child}`, ['main', 'child']]];
  const none = [['', []]];
  expect(events).toEqual([
    ...up,
    ...both,
    ...[...none, ['exit reset', []], ...up],
    ...both,
    ...[...none, ['exit exited', []]],
    ...[['exit reset', []], ...up],
    ...both,
    ...[...none, ['exit reset', []]],
  ]);
  expect(left).toBe(0);
  expect(urls).toEqual([
    ...[`/preview/${port}/?riftyRestart=1`, 'main', 503],
    ...[503, 503],
    ...[`/preview/${port}/?riftyRestart=2`, 'main', 503],
  ]);
});

for (const caller of ['restart', 'stopResident'] as const)
  test(`no-COI on OPFS, ${caller}(): the program's ports are told gone at its stop, before the flush ends`, async ({
    page,
  }) => {
    // ADR-0697: its ports go at the stop; the flush, held at the native OPFS boundary, comes after.
    await open(page, '', `kit-ports-stop-${caller}`);
    const observed = await page.evaluate(
      async ({ port, caller, replica }) => {
        const { sandbox, next } = Reflect.get(globalThis, 'seen') as Seen;
        try {
          await sandbox.toolchain.startBin({
            cwd: '/app',
            binPath: '/app/node_modules/.bin/ports',
            args: [String(port)],
            port,
          });
          const up = await next();
          const held = await sandbox.runtime.eval(
            `${replica}\nobserveNativeReplicaWrites(() => new Promise((r) => scheduler.postTask(r, { delay: 3000 })));`,
          );
          if (!held.ok) throw new Error('native boundary patch failed');
          await sandbox.fs.writeFile('/app/held.txt', 'held');
          let settled = false;
          const call =
            caller === 'restart'
              ? sandbox.restart({ preview: { src: '' } })
              : sandbox.stopResident();
          const waiting = call.finally(() => {
            settled = true;
          });
          const gone = await next();
          const inWait = !settled;
          await waiting;
          return { up, gone, inWait };
        } finally {
          sandbox.dispose();
        }
      },
      { port: PORT + 12, caller, replica: nativeReplicaProbeSource },
    );
    expect(observed).toEqual({ up: [`${PORT + 12}`, ['main']], gone: ['', []], inWait: true });
  });

test('no-COI: each listener hears the ports in order, also where one stops the program', async ({
  page,
}) => {
  await open(page);
  const heard = await page.evaluate(async (port) => {
    const { sandbox } = Reflect.get(globalThis, 'seen') as Seen;
    const heard: string[] = [];
    let stopped: Promise<unknown> | undefined;
    sandbox.runtime.on((event) => {
      if (event.type === 'ports' && event.ports.length > 0) stopped = sandbox.stopResident();
    });
    sandbox.runtime.on((event) => {
      if (event.type === 'ports') heard.push(event.ports.map((open) => open.port).join());
      if (event.type === 'exit') heard.push(event.reason);
    });
    await sandbox.project({ root: '/app' }).run(`node ports.mjs ${port}`).completion;
    await stopped;
    sandbox.dispose();
    return heard;
  }, PORT + 7);
  expect(heard).toEqual([`${PORT + 7}`, '', 'reset']);
});

test('no-COI: the preview of `startBin` stays while its server is closed, whatever its port', async ({
  page,
}) => {
  await open(page);
  const status = await page.evaluate(async () => {
    const { sandbox, next } = Reflect.get(globalThis, 'seen') as Seen;
    const { previewUrl } = await sandbox.toolchain.startBin({
      cwd: '/app',
      binPath: '/app/node_modules/.bin/ports',
      args: ['50263'],
      port: 50_263,
    });
    await next();
    await fetch(`${previewUrl}later`);
    await next();
    const { status } = await fetch(previewUrl);
    sandbox.dispose();
    return status;
  });
  // Not 503, a Service Worker that knows no such preview.
  expect(status).toBe(502);
});

test('no-COI: a Worker given up after a `runBin` tells its ports closed', async ({ page }) => {
  await open(page);
  const seen = await page.evaluate(async (port) => {
    const { sandbox, next } = Reflect.get(globalThis, 'seen') as Seen;
    // It leaves the process changed for good, so its Worker is not used again.
    await sandbox.fs.writeFile(
      '/app/ports.mjs',
      `import { Worker } from 'node:worker_threads';
Object.defineProperty(process, 'arch', { value: 'other', configurable: false });
new Worker('./none.cjs');`,
    );
    await sandbox.runtime.eval(
      `require('node:http').createServer((_, res) => res.end('eval')).listen(${port}); void 0`,
    );
    const events = [await next()];
    const run = { cwd: '/app', binPath: '/app/node_modules/.bin/ports', args: [] };
    const refused = await sandbox.toolchain.runBin(run).then(
      () => false,
      () => true,
    );
    events.push(await next());
    const ready = sandbox.runtime.isReady();
    sandbox.dispose();
    return { events, refused, ready };
  }, PORT + 8);
  const events = [
    [`${PORT + 8}`, ['eval']],
    ['', []],
  ];
  expect(seen).toEqual({ events, refused: true, ready: false });
});

test('no-COI: real Next 16 on a deployed https name, no `allowedDevOrigins`: `npm run dev` is shown by its event, an edit is a hot update, `startBin` serves it', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(420_000);
  const manifest = JSON.parse(
    readFileSync(new URL('../registry-locks/bu-next-image/package.json', import.meta.url), 'utf8'),
  );
  // Next takes the socket of a page of localhost only: ours is one, whatever site shows it (ADR-0702).
  const { site, server } = await httpsSite(String(baseURL));
  await open(page, site);
  const url = await page.evaluate(
    async (files) => {
      const { sandbox } = Reflect.get(globalThis, 'seen') as Seen;
      // Next keeps its cache in it; a sandbox does not open with one yet.
      await sandbox.fs.mkdir('/tmp', { recursive: true });
      for (const [path, body] of Object.entries(files))
        await sandbox.fs.writeFile(`/next/${path}`, body);
      const project = sandbox.project({ root: '/next' });
      const { exitCode, stderr } = await project.run('npm install --ignore-scripts').completion;
      if (exitCode !== 0) return `install: ${stderr}`;
      const shown = new Promise<string>((resolve) => {
        sandbox.runtime.on((event) => {
          const web = event.type === 'ports' && event.ports.find(({ port }) => port === 3000);
          if (web) resolve(web.previewUrl);
        });
      });
      const run = project.run('npm run dev', {
        env: {
          HOME: '/home/rifty',
          PATH: '/usr/local/bin:/usr/bin:/bin',
          NEXT_TELEMETRY_DISABLED: '1',
          // Next downloads this package itself, past `npm install`; the variable is its own tests'.
          NEXT_TEST_WASM_DIR: 'node_modules/@next/swc-wasm-nodejs',
        },
      });
      Object.assign(globalThis, { run });
      return Promise.race([
        shown,
        run.completion.then(({ stdout, stderr }) => `dev ended: ${stdout}${stderr}`),
      ]);
    },
    {
      'package.json': JSON.stringify({ ...manifest, scripts: { dev: 'next dev --webpack' } }),
      ...registryLockFile('package-lock.json', 'bu-next-image'),
      'app/layout.js': 'export default ({ children }) => <html><body>{children}</body></html>;\n',
      'app/page.js': `'use client';
import { useEffect, useState } from 'react';
export default function Page() {
  const [count, add] = useState(null);
  // Counts once React has taken the page over.
  useEffect(() => add((now) => now ?? 0), []);
  return <button id="count" onClick={() => add(count + 1)}>{\`one \${count}\`}</button>;
}
`,
    },
  );
  expect(url).toBe('/preview/3000/');
  await page.evaluate((src) => {
    const frame = document.createElement('iframe');
    frame.src = src;
    document.body.append(frame);
  }, url);
  const button = page.frameLocator('iframe').locator('#count');
  // Next builds the page when it is first asked for: 20 to 45 s, 67 s beside other load.
  await expect(button).toHaveText('one 0', { timeout: 180_000 });
  await button.click();
  await expect(button).toHaveText('one 1');
  await page.evaluate(async () => {
    const { sandbox } = Reflect.get(globalThis, 'seen') as Seen;
    const { fs } = sandbox.project({ root: '/next' });
    const text = await fs.readFile('app/page.js', 'utf8');
    await fs.writeFile('app/page.js', text.replace('one ', 'two '));
  });
  // Its state stays: a hot update, not a reload.
  await expect(button).toHaveText('two 1', { timeout: 60_000 });
  const { worker, last, startBin } = await page.evaluate(async () => {
    const { run, seen } = globalThis as unknown as {
      run: ReturnType<ReturnType<ToolchainSandbox['project']>['run']>;
      seen: Seen;
    };
    const { worker } = await run.stop();
    const last = (await Promise.all(seen.told)).slice(-2).map(([what]) => what);
    const { sandbox } = seen;
    await sandbox.fs.writeFile(
      '/next/node_modules/.bin/dev',
      "#!/usr/bin/env node\nimport('../../next.cjs');\n",
    );
    await sandbox.fs.writeFile(
      '/next/next.cjs',
      `process.env.NEXT_TEST_WASM_DIR = 'node_modules/@next/swc-wasm-nodejs';
process.env.NEXT_TELEMETRY_DISABLED = '1';
require('./node_modules/next/dist/bin/next');
`,
    );
    // Its port is opened by a process it starts, 4 to 11 s later: within the default limit.
    const { previewUrl } = await sandbox.toolchain.startBin({
      cwd: '/next',
      binPath: '/next/node_modules/.bin/dev',
      args: ['dev', '--webpack', '-p', '3000'],
      port: 3000,
    });
    const response = await fetch(previewUrl);
    const button = /<button[^>]*>[^<]*/.exec(await response.text())?.[0];
    sandbox.dispose();
    return { worker, last, startBin: [response.status, button] };
  });
  // The page's own socket to Next was open: that Worker goes, and tells its ports closed before.
  server.close();
  expect({ worker, last }).toEqual({ worker: 'replaced', last: ['', 'exit reset'] });
  expect(startBin).toEqual([200, '<button id="count">two null']);
});
