import { type Page, expect, test } from '@playwright/test';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness } from './fixtures.ts';

async function open(
  page: Page,
  mode:
    | 'default'
    | 'defer'
    | 'fallback'
    | 'manual'
    | 'pretest'
    | 'reload'
    | 'nested'
    | 'failure'
    | 'interrupt'
    | 'quota'
    | 'server' = 'defer',
) {
  await gotoHarness(page);
  return page.evaluateHandle(
    async ({ lock, mode, registryOrigin }) => {
      const load = (url: string) => import(/* @vite-ignore */ url);
      const { openWorkbench, projects }: typeof import('../../packages/workbench/src/index.ts') =
        await load('/src/browser-unit/workbench-public-entry.ts');
      const { workbenchViteHostAssets: assets } = await load(
        '/src/browser-unit/workbench-vite-host-assets.ts',
      );
      const workbench = await openWorkbench({
        deployment: {
          ...assets,
          serviceWorker: { url: '/sw.js', scope: '/' },
          previewProbeTimeoutMs: 60_000,
        },
        packageAcquisition: {
          registryUrl: '/npm-registry',
          ...(mode === 'default' ? {} : { installOnRun: true as const }),
          ...(mode === 'fallback' ? { registryOrigin } : {}),
        },
        ...(mode === 'fallback'
          ? { npmImageUrl: '/assets/npm.bin', npmImageMode: 'fallback' as const }
          : {}),
        storage: {
          persistence:
            mode === 'manual' || mode === 'reload' || mode === 'quota' ? 'required' : 'ephemeral',
        },
      });
      const hook =
        mode === 'server'
          ? `const http = require('http');
           const server = http.createServer((req, res) => {
             res.end('temporary');
             if (req.url === '/done') server.close();
           });
           server.listen(4312, () => console.log('hook listening'));`
          : mode === 'failure' || mode === 'interrupt' || mode === 'nested'
            ? `const fs = require('fs');
             if (!fs.existsSync('attempt')) {
               fs.writeFileSync('attempt', '1');
               console.log('first hook');
               ${mode === 'interrupt' ? 'setInterval(() => {}, 1000);' : 'process.exitCode = 1;'}
             } else console.log('hook recovered');`
            : undefined;
      const definition = projects.vite({
        id: 'first-install',
        viteVersion: '7.3.6',
        files: {
          '/index.html': '<h1>installed</h1>',
          ...lock,
          ...(mode === 'pretest'
            ? {
                '/package.json': JSON.stringify({
                  scripts: {
                    pretest: 'npm i --ignore-scripts',
                    test: 'echo tested',
                    postinstall: 'echo project-installed',
                  },
                }),
              }
            : {}),
          ...(hook
            ? {
                '/package.json': JSON.stringify({
                  scripts: {
                    postinstall:
                      mode === 'nested'
                        ? 'npm i --ignore-scripts && node hook.cjs'
                        : 'node hook.cjs',
                  },
                }),
                '/hook.cjs': hook,
              }
            : {}),
        },
      });
      let session = await workbench.openProject(definition);
      const stamp = async () =>
        new TextDecoder().decode(
          (await session.files.readFile('/node_modules/.rifty-install-stamp.json')).bytes,
        );
      const atOpen = mode === 'default' ? await stamp() : undefined;
      let output = '';
      function start() {
        output = '';
        const run = session.run();
        const detach = run.terminal.attach((chunk) => {
          output += chunk;
        });
        void run.exited.then(detach, detach);
        return run;
      }
      if (mode === 'manual' || mode === 'pretest') {
        const terminal = session.terminals.open();
        let text = '';
        const detach = terminal.attach((chunk) => {
          text += chunk;
        });
        const exit = await terminal.run(mode === 'manual' ? 'npm install' : 'npm test').exited;
        detach();
        if (exit.code !== 0) throw new Error(text);
        if (
          mode === 'pretest' &&
          (!text.includes('npm: installed') || text.includes('project-installed'))
        )
          throw new Error(`Expected pretest to install without scripts: ${text}`);
      }
      let run = start();
      return {
        atOpen,
        stamp,
        async stampTime() {
          const terminal = session.terminals.open();
          let text = '';
          const detach = terminal.attach((chunk) => {
            text += chunk;
          });
          try {
            const stat = terminal.run(
              `node -e "process.stdout.write(String(require('fs').statSync('node_modules/.rifty-install-stamp.json').mtimeMs))"`,
            );
            if ((await stat.exited).code !== 0) throw new Error(text);
            const time = Number(text.trim());
            if (!(time > 0)) throw new Error(`Missing stamp time: ${text}`);
            return time;
          } finally {
            detach();
            await terminal.close();
          }
        },
        output: () => output,
        async finishHook() {
          const terminal = session.terminals.open();
          const exit = await terminal.run(
            `node -e "require('http').get({port:4312,path:'/done'}, res => res.resume())"`,
          ).exited;
          await terminal.close();
          if (exit.code !== 0) throw new Error('Hook did not respond');
        },
        port: async () => (await run.ready).port,
        interrupt: () => run.signal('SIGINT'),
        exit: () => run.exited,
        readiness: () =>
          run.ready.then(
            () => 'ready',
            () => 'rejected',
          ),
        async damageLockAndReopen() {
          await run.close();
          const path = '/package-lock.json';
          const { version } = await session.files.readFile(path);
          await session.files.writeFile(path, new TextEncoder().encode('<<<<<<< HEAD'), {
            expectedVersion: version,
          });
          await session.close();
          session = await workbench.openProject(definition);
          return new TextDecoder().decode((await session.files.readFile(path)).bytes);
        },
        health: () => workbench.health.snapshot(),
        async ready() {
          const { url } = await run.ready;
          return (await fetch(url)).text();
        },
        async restart(reopen: boolean) {
          await run.close();
          if (reopen) {
            await session.close();
            session = await workbench.openProject(definition);
          }
          run = start();
        },
        close: () => workbench.close(),
      };
    },
    {
      lock: registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev'),
      mode,
      registryOrigin: new URL(registryUpstream({})).origin,
    },
  );
}

test('first registry install streams in the run terminal once across restart and reopen', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const host = await open(page);
  try {
    expect(await host.evaluate((h) => h.ready())).toContain('installed');
    const first = await host.evaluate((h) => h.output());
    expect(first).toMatch(/\$ npm install[\s\S]*npm: installed [1-9]\d* package\(s\)[\s\S]*VITE/);
    const stamp = await host.evaluate((h) => h.stamp());
    const time = await host.evaluate((h) => h.stampTime());
    for (const reopen of [false, true]) {
      await host.evaluate((h, reopen) => h.restart(reopen), reopen);
      expect(await host.evaluate((h) => h.ready())).toContain('installed');
      expect(await host.evaluate((h) => h.output())).not.toMatch(/npm install|npm: installed/);
      expect(await host.evaluate((h) => h.stamp())).toBe(stamp);
      expect(await host.evaluate((h) => h.stampTime())).toBe(time);
    }
    expect(await host.evaluate((h) => h.damageLockAndReopen())).toBe('<<<<<<< HEAD');
    expect(await host.evaluate((h) => h.health())).toMatchObject({
      disposition: 'degraded',
      issues: [{ scope: 'packages', summary: expect.stringContaining('package-lock.json') }],
    });
  } finally {
    await host.evaluate((h) => h.close());
  }
});

test('run immediately after a manual install skips the install while OPFS saves', async ({
  page,
}) => {
  test.setTimeout(240_000);
  let time: number | undefined;
  for (const mode of ['manual', 'reload'] as const) {
    const host = await open(page, mode);
    try {
      expect(await host.evaluate((h) => h.ready())).toContain('installed');
      expect(await host.evaluate((h) => h.output())).not.toMatch(/npm install|npm: installed/);
      const current = await host.evaluate((h) => h.stampTime());
      if (mode === 'manual') time = current;
      else expect(current).toBe(time);
    } finally {
      await host.evaluate((h) => h.close());
    }
  }
});

test('an install in pretest leaves the first Run to execute postinstall', async ({ page }) => {
  const host = await open(page, 'pretest');
  try {
    expect(await host.evaluate((h) => h.ready())).toContain('installed');
    expect(await host.evaluate((h) => h.output())).toMatch(
      /\$ npm install[\s\S]*\nproject-installed\r?\n[\s\S]*VITE/,
    );
  } finally {
    await host.evaluate((h) => h.close());
  }
});

test('omitting installOnRun keeps the install at open', async ({ page }) => {
  const host = await open(page, 'default');
  try {
    expect(await host.evaluate((h) => h.atOpen)).toBeTruthy();
    expect(await host.evaluate((h) => h.ready())).toContain('installed');
    expect(await host.evaluate((h) => h.output())).not.toMatch(/npm install|npm: installed/);
  } finally {
    await host.evaluate((h) => h.close());
  }
});

for (const fault of ['404', 'SIGINT', 'close'] as const) {
  test(`live npm install with a blocked registry request and ${fault}`, async ({ page }) => {
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let refuse = true;
    await page.context().route('**/npm-registry/vite/-/*.tgz', async (route) => {
      if (!refuse) return route.continue();
      held.resolve();
      await release.promise;
      await route.fulfill({ status: 404, body: 'not found' });
    });
    const host = await open(page, fault === '404' ? 'fallback' : 'defer');
    try {
      await held.promise;
      await expect.poll(() => host.evaluate((h) => h.output())).toContain('npm: installing');
      expect(await host.evaluate((h) => h.output())).not.toMatch(/npm: installed|VITE/);
      expect(await host.evaluate((h) => h.health())).toMatchObject({ disposition: 'healthy' });
      if (fault === 'close') {
        await host.evaluate((h) => h.close());
        expect(await host.evaluate((h) => h.exit())).not.toMatchObject({ code: 0 });
        return;
      }
      if (fault === 'SIGINT') {
        await host.evaluate((h) => h.interrupt());
        expect(await host.evaluate((h) => h.exit())).not.toMatchObject({ code: 0 });
        release.resolve();
      } else {
        release.resolve();
        expect(await host.evaluate((h) => h.exit())).toMatchObject({ code: 1 });
        expect(await host.evaluate((h) => h.output())).toContain('404');
      }
      expect(await host.evaluate((h) => h.readiness())).toBe('rejected');
      expect(await host.evaluate((h) => h.output())).not.toContain('VITE');
      refuse = false;
      await host.evaluate((h) => h.restart(false));
      expect(await host.evaluate((h) => h.ready())).toContain('installed');
      expect(await host.evaluate((h) => h.output())).toContain('npm: installed');
    } finally {
      release.resolve();
      await host.evaluate((h) => h.close());
    }
  });
}

for (const mode of ['failure', 'interrupt', 'nested'] as const) {
  test(`postinstall ${mode} leaves Run pending until a successful retry`, async ({ page }) => {
    const host = await open(page, mode);
    try {
      await expect
        .poll(() => host.evaluate((h) => h.output()), { timeout: 60_000 })
        .toContain('first hook');
      if (mode === 'interrupt') await host.evaluate((h) => h.interrupt());
      expect(await host.evaluate((h) => h.exit())).not.toMatchObject({ code: 0 });
      expect(await host.evaluate((h) => h.readiness())).toBe('rejected');
      await host.evaluate((h) => h.restart(false));
      expect(await host.evaluate((h) => h.ready())).toContain('installed');
      expect(await host.evaluate((h) => h.output())).toMatch(
        /npm: installed[\s\S]*hook recovered[\s\S]*VITE/,
      );
      await host.evaluate((h) => h.restart(false));
      expect(await host.evaluate((h) => h.ready())).toContain('installed');
      expect(await host.evaluate((h) => h.output())).not.toContain('npm install');
    } finally {
      await host.evaluate((h) => h.close());
    }
  });
}

test('a temporary postinstall HTTP server cannot satisfy Vite readiness', async ({ page }) => {
  const host = await open(page, 'server');
  try {
    await expect
      .poll(() => host.evaluate((h) => h.output()), { timeout: 60_000 })
      .toContain('hook listening');
    await host.evaluate((h) => h.finishHook());
    expect(await host.evaluate((h) => h.port())).not.toBe(4312);
    expect(await host.evaluate((h) => h.ready())).toContain('installed');
  } finally {
    await host.evaluate((h) => h.close());
  }
});

test('after OPFS refuses the install the next run retries once', async ({ page }) => {
  test.setTimeout(240_000);
  const cdp = await page.context().newCDPSession(page);
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.context().route(
    '**/npm-registry/vite/-/*.tgz',
    async (route) => {
      held.resolve();
      await release.promise;
      await route.continue();
    },
    { times: 1 },
  );
  const host = await open(page, 'quota');
  const origin = new URL(page.url()).origin;
  try {
    await held.promise;
    const { usage } = await cdp.send('Storage.getUsageAndQuota', { origin });
    await cdp.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: usage + 3_000_000 });
    release.resolve();
    expect(await host.evaluate((h) => h.ready())).toContain('installed');
    expect(await host.evaluate((h) => h.output())).toContain('npm: WARNING');
    await cdp.send('Storage.overrideQuotaForOrigin', { origin });
    await host.evaluate((h) => h.restart(false));
    expect(await host.evaluate((h) => h.ready())).toContain('installed');
    expect(await host.evaluate((h) => h.output())).toContain('npm: installed');
    await host.evaluate((h) => h.restart(false));
    expect(await host.evaluate((h) => h.ready())).toContain('installed');
    expect(await host.evaluate((h) => h.output())).not.toContain('npm install');
  } finally {
    release.resolve();
    await cdp.send('Storage.overrideQuotaForOrigin', { origin });
    await host.evaluate((h) => h.close());
  }
});

test('ensure at open leaves out an optional directory with a script of its own, and installs the rest', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await gotoHarness(page);
  const vite = JSON.parse(
    registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev')['/package-lock.json']!,
  );
  const optionalDependencies = { d: 'file:d' };
  const lock = {
    ...vite,
    packages: {
      '': { ...vite.packages[''], optionalDependencies },
      d: { name: 'd', version: '1.0.0', hasInstallScript: true },
      'node_modules/d': { resolved: 'd', link: true, optional: true },
      ...Object.fromEntries(Object.entries(vite.packages).filter(([path]) => path !== '')),
    },
  };
  const seen = await page.evaluate(
    async ({ files }) => {
      const load = (url: string) => import(/* @vite-ignore */ url);
      const { openWorkbench, projects }: typeof import('../../packages/workbench/src/index.ts') =
        await load('/src/browser-unit/workbench-public-entry.ts');
      const { workbenchViteHostAssets: assets } = await load(
        '/src/browser-unit/workbench-vite-host-assets.ts',
      );
      const workbench = await openWorkbench({
        deployment: { ...assets, serviceWorker: { url: '/sw.js', scope: '/' } },
        packageAcquisition: { registryUrl: '/npm-registry' },
        storage: { persistence: 'ephemeral' },
      });
      try {
        const session = await workbench.openProject(
          projects.vite({ id: 'optional-directory', viteVersion: '7.3.6', files }),
        );
        const has = (path: string) => session.files.readFile(path).then(Boolean, () => false);
        return {
          health: workbench.health.snapshot(),
          vite: await has('/node_modules/vite/package.json'),
          d: await has('/node_modules/d/package.json'),
          ran: await has('/d/ran'),
        };
      } finally {
        await workbench.close();
      }
    },
    {
      files: {
        '/index.html': '<h1>installed</h1>',
        '/package.json': JSON.stringify({ optionalDependencies }),
        '/package-lock.json': JSON.stringify(lock),
        '/d/package.json': JSON.stringify({
          name: 'd',
          version: '1.0.0',
          scripts: { postinstall: 'echo ran > ran' },
        }),
      },
    },
  );
  // npm 11.21.3 runs the script; nobody runs it here (`tests/integration/npm-optional-script-without-host.parity.test.ts`).
  expect(seen).toEqual({
    health: { disposition: 'healthy', issues: [] },
    vite: true,
    d: false,
    ran: false,
  });
});
