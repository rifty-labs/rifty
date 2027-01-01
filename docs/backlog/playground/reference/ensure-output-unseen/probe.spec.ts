// Probe, not a lane row (it would pin the gap): where a warning of the Workbench's own install (ensure) shows. Copy to
// tests/browser-unit/, run `PROBE_OUT=<file> npx playwright test --config playwright.browser-unit.config.ts <it>`;
// `seen` lists page and Worker console (Playwright and CDP, nested Workers too; a control Worker proves the capture).
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  padToBlock,
} from '../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import { attemptBootOwner, closeOwner, execLine, gotoHarness } from './fixtures.ts';

const UPSTREAM = 'https://registry.npmjs.org';
const PACKAGES: Record<string, object> = {
  'zz-ok': { scripts: { postinstall: 'echo ran > "$INIT_CWD/ran"' } },
  'zz-asks-ok': { optionalDependencies: { 'zz-ok': '1.0.0' } },
};
const published = Object.entries(PACKAGES).map(([name, fields]) => {
  const manifest = { name, version: '1.0.0', ...fields };
  const body = new TextEncoder().encode(JSON.stringify(manifest));
  const tarball = gzipSync(
    concat(
      buildHeader('package/package.json', body.length, '0', { mode: 0o644 }),
      padToBlock(body),
      TAR_TRAILER,
    ),
  );
  const path = `/${name}/-/${name}-1.0.0.tgz`;
  const integrity = `sha512-${createHash('sha512').update(tarball).digest('base64')}`;
  return {
    name,
    path,
    tarball,
    entry: { ...manifest, dist: { tarball: `${UPSTREAM}${path}`, integrity } },
  };
});

test('probe: ensure of an optional package with a script', async ({ page }) => {
  test.setTimeout(240_000);
  const seen: string[] = [];
  const keep = (where: string, type: string, text: string) =>
    seen.push(`${where} ${type}: ${text}`);
  page.on('console', (m) =>
    keep(`console[${m.worker?.()?.url().split('/').pop() ?? 'page'}]`, m.type(), m.text()),
  );
  page.on('worker', (w) => {
    seen.push(`worker ${w.url().split('/').pop()}`);
    (
      w as unknown as { on(e: string, f: (m: { type(): string; text(): string }) => void): void }
    ).on?.('console', (m) =>
      keep(`worker.on(console)[${w.url().split('/').pop()}]`, m.type(), m.text()),
    );
  });
  // Every worker, nested ones too, over CDP (not flattened): Runtime.consoleAPICalled and Log.entryAdded.
  const cdp = await page.context().newCDPSession(page);
  let nextId = 1;
  type Route = string[];
  const wrap = (route: Route, inner: object): Promise<unknown> => {
    let message = JSON.stringify({ id: nextId++, ...inner });
    for (let at = route.length - 1; at >= 1; at--)
      message = JSON.stringify({
        id: nextId++,
        method: 'Target.sendMessageToTarget',
        params: { sessionId: route[at], message },
      });
    return cdp
      .send('Target.sendMessageToTarget', { sessionId: route[0]!, message })
      .catch((e) => seen.push(`cdp send failed ${e}`));
  };
  const enable = (route: Route) => {
    for (const method of ['Runtime.enable', 'Log.enable']) void wrap(route, { method });
    void wrap(route, {
      method: 'Target.setAutoAttach',
      params: { autoAttach: true, waitForDebuggerOnStart: false, flatten: false },
    });
  };
  const onMessage = (route: Route, raw: string) => {
    const message = JSON.parse(raw) as {
      method?: string;
      params?: {
        sessionId: string;
        message: string;
        targetInfo: { type: string; url: string };
        type: string;
        args: { value?: unknown; description?: string }[];
        entry: { level: string; text: string };
      };
    };
    if (message.method === 'Target.attachedToTarget') {
      const child = [...route, message.params!.sessionId];
      seen.push(
        `cdp attached ${message.params!.targetInfo.type} ${message.params!.targetInfo.url.split('/').pop()} depth ${child.length}`,
      );
      enable(child);
    } else if (message.method === 'Target.receivedMessageFromTarget') {
      onMessage([...route, message.params!.sessionId], message.params!.message);
    } else if (message.method === 'Runtime.consoleAPICalled') {
      const text = message.params!.args.map((a) => String(a.value ?? a.description)).join(' ');
      keep(`cdp-console[depth ${route.length}]`, message.params!.type, text);
    } else if (message.method === 'Log.entryAdded') {
      keep(
        `cdp-log[depth ${route.length}]`,
        message.params!.entry.level,
        message.params!.entry.text,
      );
    }
  };
  cdp.on('Target.attachedToTarget', (params) => {
    seen.push(
      `cdp attached ${params.targetInfo.type} ${params.targetInfo.url.split('/').pop()} depth 1`,
    );
    enable([params.sessionId]);
  });
  cdp.on('Target.receivedMessageFromTarget', (params) =>
    onMessage([params.sessionId], params.message),
  );
  await cdp.send('Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: false,
  });
  const server = createServer((request, response) => {
    const path = decodeURIComponent(request.url ?? '/');
    request.resume();
    const file = published.find((entry) => entry.path === path);
    if (file) return response.end(file.tarball);
    const found = published.find(({ name }) => path === `/${name}`);
    if (!found) return response.writeHead(404).end('{"error":"Not found"}');
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({
        name: found.name,
        'dist-tags': { latest: '1.0.0' },
        versions: { '1.0.0': found.entry },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await page.context().route('**/npm-registry/**', (route) => {
    const { pathname, search } = new URL(route.request().url());
    return route.continue({
      url: `http://127.0.0.1:${port}${pathname.slice('/npm-registry'.length)}${search}`,
    });
  });
  const out: Record<string, unknown> = {};
  try {
    await gotoHarness(page);
    await page.evaluate(() => console.warn('PAGE CONTROL'));
    // A worker, and one inside it, that console.warn: proves the CDP capture of nested workers.
    await page.evaluate(() => {
      const inner = `console.warn('NESTED WORKER CONTROL')`;
      const outer = `console.warn('WORKER CONTROL'); new Worker(URL.createObjectURL(new Blob([${JSON.stringify("console.warn('NESTED WORKER CONTROL')")}], { type: 'text/javascript' })));`;
      void inner;
      new Worker(URL.createObjectURL(new Blob([outer], { type: 'text/javascript' })));
    });
    await page.waitForTimeout(1500);
    out.open = await attemptBootOwner(page, {
      workspaceId: 'zz-optional-probe',
      persistence: 'ephemeral',
      plan: {
        kind: 'node-cli',
        id: 'scratch',
        starterId: 'zz-optional-probe',
        templateId: 'browser-unit:zz-optional-probe',
        files: {
          '/package.json': `${JSON.stringify({ name: 'app', version: '1.0.0', private: true })}\n`,
          '/main.cjs':
            "try { require('zz-ok'); console.log('loads'); } catch (e) { console.log(e.code, e.message); }\n",
        },
        dependencies: { 'zz-asks-ok': '1.0.0' },
        firstMaterialization: { kind: 'install' },
        entryPath: '/main.cjs',
      },
    });
    seen.push('--- opened');
    if ((out.open as { ok: boolean }).ok) {
      for (const line of [
        'ls node_modules',
        'ls -la node_modules/zz-ok',
        'cat node_modules/.package-lock.json',
        'cat package.json',
        'node main.cjs',
        'npm install',
        'ls node_modules',
        'cat ran',
        'node main.cjs',
      ])
        out[line] = await execLine(page, line);
    }
  } finally {
    out.seen = seen;
    writeFileSync(process.env.PROBE_OUT ?? '/dev/null', JSON.stringify(out, null, 1));
    await closeOwner(page).catch(() => {});
    server.close();
  }
  expect(out.open).toBeDefined();
});
