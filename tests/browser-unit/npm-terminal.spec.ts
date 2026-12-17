import { expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import semver from '../integration/fixtures/registry/semver-7.8.4.json' with { type: 'json' };
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';

import { expressTable } from './fixtures/npm-express/scenario.ts';

const npmImageUrl = '/assets/npm.bin';
test('Workbench terminal and nested scripts use the mounted npm and npx', async ({ page }) => {
  await gotoHarness(page);
  const image = buildNpmImage();
  let requests = 0;
  await page.context().route('**/assets/npm.bin', (route) => {
    requests++;
    return route.fulfill({ body: image, contentType: 'application/octet-stream' });
  });
  await bootOwner(page, { workspaceId: 'npm-path', template: 'hidden-empty', npmImageUrl });
  try {
    expect(requests).toBe(0);
    expect(await execLine(page, 'which npm npx')).toEqual({
      exit: 0,
      out: '/usr/local/bin/npm\n/usr/local/bin/npx\n',
    });
    await page.evaluate(async (url) => {
      const f = await import(/* @vite-ignore */ url);
      await f.writeProjectText(
        '/scratch/package.json',
        JSON.stringify({ name: 'app', scripts: { probe: 'npm --version && npx --version' } }),
      );
    }, sealedWorkbenchFixtureUrl);
    const probe = await execLine(page, 'npm run probe');
    expect(probe.exit, probe.out).toBe(0);
    expect(probe.out).toContain('11.21.3\n11.21.3');
    expect(requests).toBe(1);
  } finally {
    await closeOwner(page);
  }
});

test('typed npm install express matches Node and serves a request', async ({ page }) => {
  test.setTimeout(240_000);
  await expressTable(page, 'workbench-terminal', async ({ origin, project }) => {
    await gotoHarness(page);
    await page
      .context()
      .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
    const options = {
      workspaceId: 'npm-install',
      persistence: 'required' as const,
      namespace: 'npm-install',
      registryOrigin: origin,
      npmImageUrl,
    };
    await bootOwner(page, options);
    try {
      return await page.evaluate(
        async ({ url, project, options }) => {
          const f = await import(/* @vite-ignore */ url);
          await f.writeProjectText('/scratch/app/package.json', project.manifest);
          await f.writeProjectText('/scratch/app/serve.cjs', project.serve);
          await f.writeProjectText('/scratch/inspect.cjs', project.inspect);
          let terminal = f.currentProject().terminals.open();
          const run = async (line: string) => {
            const output = { stdout: '', stderr: '' };
            const detach = terminal.attach((s: string, stream: 'stdout' | 'stderr') => {
              output[stream] += s;
            });
            try {
              const command = terminal.run(line);
              const status = await command.exited;
              await command.close();
              if (status.code !== 0)
                throw Error(`${line} failed: ${JSON.stringify({ status, output }).slice(0, 1200)}`);
              return { ...output, exitCode: status.code };
            } finally {
              detach();
            }
          };
          // The reference captures pipes. Ask the interactive npm to use the same plain output.
          await run('echo color=false > /home/rifty/.npmrc');
          await run('echo progress=false >> /home/rifty/.npmrc');
          await run('cd app');
          const install = async (line: string) => ({
            command: await run(line),
            inspect: await run('node ../inspect.cjs'),
          });
          const first = await install('npm install express');
          await f.closeSealedWorkbenchFixture();
          await f.openSealedWorkbenchFixture(options);
          terminal = f.currentProject().terminals.open();
          await run('cd app');
          const serve = await run('node serve.cjs');
          await f.writeProjectText('/scratch/app/node_modules/stale', 'stale');
          const ci = await install('npm ci');
          await f.writeProjectText(
            '/scratch/app/hold.cjs',
            "require('express')().listen(3613,()=>console.log('started on 3613'))",
          );
          await f.writeProjectText(
            '/scratch/app/package.json',
            JSON.stringify({ name: 'app', scripts: { start: 'node hold.cjs' } }),
          );
          for (let i = 0; i < 2; i++) {
            const stopped = await f.executeProjectLineUntil(
              'npm --prefix app --offline --no-update-notifier run start',
              'started on 3613',
            );
            // ADR-0341 exposes the supervised child's physical exit, distinct from shell status 130.
            if (stopped.exit.signal !== 'SIGTERM' || stopped.exit.code !== null)
              throw Error(JSON.stringify(stopped));
          }
          return { install: first, serve, ci };
        },
        { url: sealedWorkbenchFixtureUrl, project, options },
      );
    } finally {
      await closeOwner(page);
    }
  });
});

test('image faults stop the command and leave the terminal usable', async ({ page }) => {
  await gotoHarness(page);
  const image = buildNpmImage();
  let requests = 0;
  await page.context().route('**/assets/npm.bin', async (route) => {
    requests++;
    if (requests === 1) return route.fulfill({ status: 404 });
    if (requests === 2) return route.fulfill({ body: 'broken' });
    if (requests === 3) {
      await page.evaluate(() => window.dispatchEvent(new Event('image-requested')));
      return;
    }
    await route.fulfill({ body: image });
  });
  await bootOwner(page, { workspaceId: 'npm-faults', npmImageUrl });
  try {
    const results = await page.evaluate(async (url) => {
      const f = await import(/* @vite-ignore */ url);
      const terminal = f.currentProject().terminals.open();
      let output = '';
      const detach = terminal.attach((s: string) => {
        output += s;
      });
      const run = async (line: string, stop = false) => {
        const command = terminal.run(line);
        if (stop)
          window.addEventListener('image-requested', () => void command.stop().catch(() => {}), {
            once: true,
          });
        try {
          return await command.exited;
        } catch (e) {
          return String(e);
        } finally {
          await command.close().catch(() => {});
        }
      };
      try {
        const missing = await run('echo unexpected');
        const corrupt = await run('echo unexpected');
        const stopped = await run('echo unexpected', true);
        const ok = await run('which npm');
        return { missing, corrupt, stopped, ok, output };
      } finally {
        detach();
      }
    }, sealedWorkbenchFixtureUrl);
    expect(results.missing).toMatch(/npm.*image.*404/i);
    expect(results.corrupt).toMatch(/npm.*image/i);
    expect(results.stopped).toMatch(/npm.*image.*aborted/i);
    expect(results.ok).toEqual({ code: 0, signal: null });
    expect(results.output).toBe('/usr/local/bin/npm\n');
    expect(requests).toBe(4);
  } finally {
    await closeOwner(page);
  }
});

test('the default terminal loads no image and original npm refuses a client tree on reopen', async ({
  page,
}) => {
  await gotoHarness(page);
  const options = {
    workspaceId: 'npm-refusal',
    persistence: 'required' as const,
    namespace: 'npm-refusal',
  };
  let requests = 0;
  await page.context().route('**/assets/npm.bin', (route) => {
    requests++;
    return route.abort();
  });
  await bootOwner(page, options);
  try {
    expect((await execLine(page, 'which npm')).out).toBe('npm\n');
    expect((await execLine(page, 'echo keep > keep')).exit).toBe(0);
    const result = await execLine(page, 'npm install');
    expect(result.exit, result.out).toBe(0);
    expect((await execLine(page, 'ls -a node_modules')).out).toContain('.rifty-install-stamp.json');
  } finally {
    await closeOwner(page);
  }
  await expect(bootOwner(page, { ...options, npmImageUrl })).rejects.toThrow(
    /npm-client installation/i,
  );
  expect(requests).toBe(0);
});

test('an installed global sibling runs beside the protected npm image', async ({ page }) => {
  await gotoHarness(page);
  await page
    .context()
    .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await page.context().route('**/npm-registry/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/semver'))
      return route.fulfill({
        json: {
          name: 'semver',
          'dist-tags': { latest: semver.version },
          versions: {
            [semver.version]: {
              ...semver,
              dist: { ...semver.dist, tarball: semver.dist.upstreamTarball },
            },
          },
        },
      });
    if (url.pathname.endsWith('/semver-7.8.4.tgz'))
      return route.fulfill({ path: 'tests/integration/fixtures/registry/semver-7.8.4.tgz' });
    return route.fulfill({ status: 404 });
  });

  await bootOwner(page, {
    workspaceId: 'npm-global',
    npmImageUrl,
    registryOrigin: new URL(registryUpstream({})).origin,
  });
  try {
    const install = await execLine(page, 'npm install -g semver');
    expect(install.exit, install.out).toBe(0);
    expect(await execLine(page, 'semver 1.2.3')).toEqual({ exit: 0, out: '1.2.3\n' });
    const mutate = await execLine(
      page,
      `node -e "try { require('fs').unlinkSync('/usr/local/bin/npm') } catch(e) { console.log(e.code) }"`,
    );
    expect(mutate).toEqual({ exit: 0, out: 'EROFS\n' });
    expect(await execLine(page, 'npm --version')).toEqual({ exit: 0, out: '11.21.3\n' });
  } finally {
    await closeOwner(page);
  }
});

test('a synchronous child can run Node with npm as its entry', async ({ page }) => {
  await gotoHarness(page);
  await page
    .context()
    .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await bootOwner(page, { workspaceId: 'npm-sync', npmImageUrl });
  try {
    const child = await execLine(
      page,
      `node -e "process.stdout.write(require('child_process').execSync('node /usr/local/bin/npm --version'))"`,
    );
    expect(child).toEqual({ exit: 0, out: '11.21.3\n' });
  } finally {
    await closeOwner(page);
  }
});

test('concurrent terminals share cold npm discovery with a custom project root', async ({
  page,
}) => {
  await gotoHarness(page);
  let requests = 0;
  await page.context().route('**/assets/npm.bin', (route) => {
    requests++;
    return route.fulfill({ body: buildNpmImage() });
  });
  await bootOwner(page, {
    workspaceId: 'npm-complete',
    publicProjectRoot: '/workspace',
    npmImageUrl,
  });
  try {
    const completions = await page.evaluate(async (url) => {
      const f = await import(/* @vite-ignore */ url);
      const terminals = f.currentProject().terminals;
      return Promise.all([terminals.open().complete('np', 2), terminals.open().complete('np', 2)]);
    }, sealedWorkbenchFixtureUrl);
    for (const result of completions)
      expect(result?.items).toEqual([
        { value: 'npm ', display: 'npm' },
        { value: 'npx ', display: 'npx' },
      ]);
    expect(await execLine(page, 'which npm')).toEqual({ exit: 0, out: '/usr/local/bin/npm\n' });
    expect(requests).toBe(1);
  } finally {
    await closeOwner(page);
  }
});

test('plain openWorkbench defers acquisition to original npm and never starts npm-client', async ({
  page,
}) => {
  await gotoHarness(page);
  const registry: string[] = [];
  await page.context().route('**/npm-registry/**', (route) => {
    registry.push(route.request().url());
    return route.fulfill({ status: 404 });
  });
  await page
    .context()
    .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  const result = await page.evaluate(async (npmImageUrl) => {
    const api = '/src/browser-unit/workbench-public-entry.ts';
    const host = '/src/browser-unit/workbench-vite-host-assets.ts';
    const { openWorkbench, projects } = await import(/* @vite-ignore */ api);
    const { workbenchViteHostAssets: assets } = await import(/* @vite-ignore */ host);
    const workbench = await openWorkbench({
      deployment: { workers: assets.workers, serviceWorker: { url: '/sw.js', scope: '/' } },
      packageAcquisition: { registryUrl: '/npm-registry' },
      storage: { persistence: 'ephemeral' },
      npmImageUrl,
    });
    try {
      const project = await workbench.openProject(
        projects.vite({ id: 'bare', files: { '/index.html': 'ok' } }),
      );
      const terminal = project.terminals.open();
      let out = '';
      terminal.attach((s: string) => {
        out += s;
      });
      const command = terminal.run('which npm');
      await command.exited;
      await command.close();
      return out;
    } finally {
      await workbench.close();
    }
  }, npmImageUrl);
  expect(result).toBe('/usr/local/bin/npm\n');
  expect(registry).toEqual([]);
});
