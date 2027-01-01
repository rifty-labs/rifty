import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Page, expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import semver from '../integration/fixtures/registry/semver-7.8.4.json' with { type: 'json' };
import {
  bootOwner,
  closeOwner,
  execLine,
  execLineKeys,
  execLineUntil,
  gotoHarness,
  readOwnerFile,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';
import * as broken from './fixtures/npm-broken-package.ts';
import { cli, extractNpm } from './fixtures/npm-express/oracle.ts';
import { expressTable, npmRecordings } from './fixtures/npm-express/scenario.ts';
import * as between from './fixtures/npm-install-between.ts';
import { serveWorkspaceTypeScript } from './fixtures/workspace-typescript.ts';
import { UNPACK } from './fixtures/zlib-scenario.ts';

const npmImageUrl = '/assets/npm.bin';
const registryOrigin = new URL(registryUpstream({})).origin;

// npm's background update check uses the recorded packument, even for script runs.
async function serveUpdateCheck(page: Page) {
  await page
    .context()
    .route('**/npm-registry/npm', (route) =>
      route.fulfill({ body: npmRecordings().get('GET /npm'), contentType: 'application/json' }),
    );
}

test('Workbench terminal and nested scripts use the mounted npm and npx', async ({ page }) => {
  await gotoHarness(page);
  await serveUpdateCheck(page);
  const image = buildNpmImage();
  let requests = 0;
  await page.context().route('**/assets/npm.bin', (route) => {
    requests++;
    return route.fulfill({ body: image, contentType: 'application/octet-stream' });
  });
  await bootOwner(page, {
    workspaceId: 'npm-path',
    template: 'hidden-empty',
    registryOrigin,
    npmImageUrl,
  });
  try {
    expect(requests).toBe(0);
    expect(await execLine(page, 'which npm npx')).toEqual({
      exit: 0,
      out: '/usr/local/bin/npm\n/usr/local/bin/npx\n',
    });
    expect(await execLine(page, 'PATH=/bin which npm npx')).toEqual({ exit: 1, out: '' });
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

    // SQLite and fs name the same file under /usr/local, whose parents come from the image.
    await page.evaluate(async (url) => {
      const f = await import(/* @vite-ignore */ url);
      await f.writeProjectText(
        '/scratch/db.cjs',
        `const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('/usr/local/lib/app.db');
if (process.argv[2]) db.exec('create table t(x); insert into t values(42)');
console.log(db.prepare('select x from t').get().x, require('node:fs').statSync('/usr/local/lib/app.db').size);
db.close();`,
      );
    }, sealedWorkbenchFixtureUrl);
    // Node 24.16.0 on a terminal (tests/fixtures/pty.py, PTY_SESSION_ENV) colours numbers.
    for (const line of ['node db.cjs create', 'node db.cjs'])
      expect(await execLine(page, line)).toEqual({
        exit: 0,
        out: '\x1b[33m42\x1b[39m \x1b[33m8192\x1b[39m\n',
      });
  } finally {
    await closeOwner(page);
  }
});

// Node 24.16.0 + npm 11.21.3 (the vendored tgz this image is built from): `env -i HOME=<empty dir>
// node package/bin/npm-cli.js init -y` in a fresh directory `my-app`, exit 0, read 2026-12-20;
// sha256 8f478cdcb524875612382b454b3a9715bdc9e09b814468493acc98b9b2a3f30f.
const nodeInitManifest = `{
  "name": "my-app",
  "version": "1.0.0",
  "description": "",
  "main": "index.js",
  "scripts": {
    "test": "echo \\"Error: no test specified\\" && exit 1"
  },
  "keywords": [],
  "author": "",
  "license": "ISC",
  "type": "commonjs"
}
`;

test('typed npm init -y writes the package.json Node writes', async ({ page }) => {
  await gotoHarness(page);
  await serveUpdateCheck(page);
  await page
    .context()
    .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await bootOwner(page, {
    workspaceId: 'npm-init',
    template: 'hidden-empty',
    registryOrigin,
    npmImageUrl,
  });
  try {
    // promzard (init-package-json) runs the init input through `new Module(file, module)`.
    const init = await execLine(page, 'mkdir my-app && cd my-app && npm init -y');
    expect(init.exit, init.out).toBe(0);
    const written = await readOwnerFile(page, '/scratch/my-app/package.json');
    expect(written.text).toBe(nodeInitManifest);
  } finally {
    await closeOwner(page);
  }
});

// Node 24.16.0 + npm 11.21.3 under a PTY (python pty), Enter at each prompt.
const nodeInteractiveInitManifest = `{
  "name": "my-app",
  "version": "1.0.0",
  "description": "",
  "license": "ISC",
  "author": "",
  "type": "commonjs",
  "main": "index.js",
  "scripts": {
    "test": "echo \\"Error: no test specified\\" && exit 1"
  }
}
`;
const INIT_PROMPTS = [
  'package name: ',
  'version: ',
  'description: ',
  'entry point: ',
  'test command: ',
  'git repository: ',
  'keywords: ',
  'author: ',
  'license: ',
  'type: ',
  'Is this OK? ',
];

test('interactive npm init with Enter at each prompt writes the package.json Node writes', async ({
  page,
}) => {
  await gotoHarness(page);
  await serveUpdateCheck(page);
  await page
    .context()
    .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await bootOwner(page, {
    workspaceId: 'npm-init-tty',
    template: 'hidden-empty',
    registryOrigin,
    npmImageUrl,
  });
  try {
    expect((await execLine(page, 'mkdir my-app')).exit).toBe(0);
    const init = await execLineKeys(
      page,
      'cd my-app && npm init',
      INIT_PROMPTS.map((after) => ({ after, key: '\r' })),
    );
    expect(init.exit, init.out).toEqual({ code: 0, signal: null });
    const written = await readOwnerFile(page, '/scratch/my-app/package.json');
    expect(written.text).toBe(nodeInteractiveInitManifest);
  } finally {
    await closeOwner(page);
  }
});

// Every `npm init -y` project: `npm test` is `echo "Error: no test specified" && exit 1`. Both
// manifests come from each runtime's own `npm init -y` in the same run.
test('npm init -y then npm test prints the message and exits 1, as Node', async ({ page }) => {
  // The reference captures pipes: the interactive npm asked for the same plain output.
  const npmrc = 'color=false\nprogress=false\nupdate-notifier=false\n';
  const dir = mkdtempSync(join(tmpdir(), 'npm-init-test-'));
  let node: {
    manifest: string;
    test: { exit: number | null; stdout: string; stderr: string };
  };
  try {
    extractNpm(dir);
    const cwd = join(dir, 'app');
    mkdirSync(cwd);
    writeFileSync(join(dir, '.npmrc'), npmrc);
    const npm = (arg: string) =>
      spawnSync(process.execPath, [cli, arg, ...(arg === 'init' ? ['-y'] : [])], {
        cwd,
        env: { HOME: dir, PATH: '/usr/bin:/bin' },
        encoding: 'utf8',
        timeout: 30_000,
      });
    const init = npm('init');
    expect(init.status, init.stderr).toBe(0);
    const run = npm('test');
    node = {
      manifest: readFileSync(join(cwd, 'package.json'), 'utf8'),
      test: { exit: run.status, stdout: run.stdout, stderr: run.stderr },
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  expect(node.test).toEqual({
    exit: 1,
    stdout:
      '\n> app@1.0.0 test\n> echo "Error: no test specified" && exit 1\n\nError: no test specified\n',
    stderr: '',
  });

  await gotoHarness(page);
  await page
    .context()
    .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await bootOwner(page, {
    workspaceId: 'npm-init-test',
    template: 'hidden-empty',
    registryOrigin,
    npmImageUrl,
  });
  try {
    const rifty = await page.evaluate(
      async ({ url, npmrc }) => {
        const f = await import(/* @vite-ignore */ url);
        const terminal = f.currentProject().terminals.open();
        const run = async (line: string) => {
          const output = { stdout: '', stderr: '' };
          const detach = terminal.attach((s: string, stream: 'stdout' | 'stderr') => {
            output[stream] += s;
          });
          try {
            const command = terminal.run(line);
            const status = await command.exited;
            await command.close();
            return { exit: status.code, ...output };
          } finally {
            detach();
          }
        };
        // Node's reading: the same ~/.npmrc, written as a user would.
        for (const [index, setting] of npmrc.trim().split('\n').entries())
          await run(`echo ${setting} ${index === 0 ? '>' : '>>'} /home/rifty/.npmrc`);
        await run('mkdir app');
        await run('cd app');
        const init = await run('npm init -y');
        return { init, test: await run('npm test') };
      },
      { url: sealedWorkbenchFixtureUrl, npmrc },
    );
    expect(rifty.init.exit, rifty.init.stderr).toBe(0);
    expect((await readOwnerFile(page, '/scratch/app/package.json')).text).toBe(node.manifest);
    expect(rifty.test).toEqual(node.test);
  } finally {
    await closeOwner(page);
  }
});

test('typed npm install express matches Node and serves a request', async ({ page }) => {
  test.setTimeout(240_000);
  await checkExpress(page, 'workbench');
});

test('npm ci after persistent reopen matches Node and serves Express', async ({ page }) => {
  test.setTimeout(240_000);
  await checkExpress(page, 'workbench-ci');
});

async function checkExpress(page: Page, host: 'workbench' | 'workbench-ci') {
  await expressTable(
    page,
    host,
    async ({ origin, project, lockfile }) => {
      await gotoHarness(page);
      await page
        .context()
        .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
      const options = {
        workspaceId: host,
        persistence: host === 'workbench-ci' ? ('required' as const) : ('ephemeral' as const),
        namespace: host,
        registryOrigin: origin,
        npmImageUrl,
      };
      await bootOwner(page, options);
      try {
        return await page.evaluate(
          async ({ url, project, options, lockfile }) => {
            const f = await import(/* @vite-ignore */ url);
            await f.writeProjectText('/scratch/app/package.json', project.manifest);
            await f.writeProjectText('/scratch/app/serve.cjs', project.serve);
            await f.writeProjectText('/scratch/inspect.cjs', project.inspect);
            if (options.workspaceId === 'workbench-ci') {
              if (!lockfile) throw Error('missing Node lockfile');
              await f.writeProjectText('/scratch/app/package-lock.json', lockfile);
              await f.writeProjectText('/scratch/app/node_modules/stale', 'stale');
              await f.closeSealedWorkbenchFixture();
              await f.openSealedWorkbenchFixture(options);
              const marker = await f.readProjectText('/scratch/app/node_modules/stale');
              if (marker.text !== 'stale') throw Error('missing saved tree before npm ci');
            }
            const terminal = f.currentProject().terminals.open();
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
                  throw Error(
                    `${line} failed: ${JSON.stringify({ status, output }).slice(0, 1200)}`,
                  );
                return { ...output, exitCode: status.code };
              } finally {
                detach();
              }
            };
            // The reference captures pipes. Ask the interactive npm to use the same plain output.
            await run('echo color=false > /home/rifty/.npmrc');
            await run('echo progress=false >> /home/rifty/.npmrc');
            await run('cd app');
            const command = await run(lockfile ? 'npm ci' : 'npm install express');
            const inspect = await run('node ../inspect.cjs');
            return { install: { command, inspect }, serve: await run('node serve.cjs') };
          },
          { url: sealedWorkbenchFixtureUrl, project, options, lockfile },
        );
      } finally {
        await closeOwner(page);
      }
    },
    'terminal',
  );
}

test('npm run starts, stops and restarts Express on the same port', async ({ page }) => {
  test.setTimeout(240_000);
  const responses = npmRecordings();
  await gotoHarness(page);
  await page
    .context()
    .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await page.context().route('**/npm-registry/**', (route) => {
    const req = route.request();
    const { pathname, search } = new URL(req.url());
    const key = `${req.method()} ${pathname.slice('/npm-registry'.length)}${search}`;
    const body = responses.get(key);
    return body
      ? route.fulfill({
          body,
          contentType: key.endsWith('.tgz') ? 'application/octet-stream' : 'application/json',
        })
      : route.fulfill({ status: 404 });
  });
  await bootOwner(page, {
    workspaceId: 'npm-restart',
    registryOrigin,
    npmImageUrl,
  });
  try {
    await page.evaluate(async (url) => {
      const f = await import(/* @vite-ignore */ url);
      await f.writeProjectText(
        '/scratch/hold.cjs',
        "require('express')().listen(3613,()=>console.log('started on 3613'))",
      );
      await f.writeProjectText(
        '/scratch/package.json',
        JSON.stringify({ name: 'app', private: true, scripts: { start: 'node hold.cjs' } }),
      );
    }, sealedWorkbenchFixtureUrl);
    const install = await execLine(page, 'npm install express --no-update-notifier');
    expect(install.exit, install.out).toBe(0);
    expect((await execLine(page, 'ls -a node_modules')).out).not.toContain(
      '.rifty-install-stamp.json',
    );
    for (let i = 0; i < 2; i++) {
      const stopped = await execLineUntil(
        page,
        'npm --offline --no-update-notifier run start',
        'started on 3613',
      );
      // ADR-0341 exposes the supervised child's physical exit, distinct from shell status 130.
      expect(stopped.exit, stopped.out).toEqual({ code: null, signal: 'SIGTERM' });
    }
  } finally {
    await closeOwner(page);
  }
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
  await bootOwner(page, { workspaceId: 'npm-faults', registryOrigin, npmImageUrl });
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
  await expect(bootOwner(page, { ...options, registryOrigin, npmImageUrl })).rejects.toThrow(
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

  await serveUpdateCheck(page);
  await bootOwner(page, {
    workspaceId: 'npm-global',
    npmImageUrl,
    registryOrigin,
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
    const chown = await execLine(
      page,
      `node -e "const fs=require('fs'),p='/usr/local/bin/npm',s=fs.statSync(p);try{fs.chownSync(p,s.uid,s.gid)}catch(e){console.log(e.code,e.errno,e.syscall,e.path)}"`,
    );
    // Node 24.16.0 on a terminal (tests/fixtures/pty.py, PTY_SESSION_ENV) colours the errno.
    expect(chown).toEqual({
      exit: 0,
      out: 'EROFS \x1b[33m-30\x1b[39m chown /usr/local/bin/npm\n',
    });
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
  await serveUpdateCheck(page);
  await bootOwner(page, { workspaceId: 'npm-sync', registryOrigin, npmImageUrl });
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
    registryOrigin,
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
        { value: 'nproc ', display: 'nproc' },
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
  const result = await page.evaluate(
    async ({ npmImageUrl, registryOrigin }) => {
      const api = '/src/browser-unit/workbench-public-entry.ts';
      const host = '/src/browser-unit/workbench-vite-host-assets.ts';
      const { openWorkbench, projects } = await import(/* @vite-ignore */ api);
      const { workbenchViteHostAssets: assets } = await import(/* @vite-ignore */ host);
      const workbench = await openWorkbench({
        deployment: { workers: assets.workers, serviceWorker: { url: '/sw.js', scope: '/' } },
        packageAcquisition: { registryUrl: '/npm-registry', registryOrigin },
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
    },
    { npmImageUrl, registryOrigin },
  );
  expect(result).toBe('/usr/local/bin/npm\n');
  expect(registry).toEqual([]);
});

test('project.run serves the configured Node port through original npm', async ({ page }) => {
  await gotoHarness(page);
  await serveUpdateCheck(page);
  await page
    .context()
    .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await bootOwner(page, {
    workspaceId: 'npm-port',
    npmImageUrl,
    registryOrigin,
    plan: {
      id: 'scratch',
      starterId: 'npm-port',
      templateId: 'npm-port',
      kind: 'node-server',
      port: 3614,
      entryPath: '/server.cjs',
      firstMaterialization: { kind: 'install' },
      files: {
        '/package.json': '{"name":"server","private":true}',
        '/server.cjs':
          "const port = Number(process.env.PORT); if (!port) throw Error('missing PORT'); require('http').createServer((req,res)=>res.end(String(port))).listen(port)",
      },
    },
  });
  try {
    const response = await page.evaluate(async (url) => {
      const f = await import(/* @vite-ignore */ url);
      const run = f.currentProject().run();
      try {
        const preview = await run.ready;
        return await (await fetch(preview.url)).text();
      } finally {
        await run.close();
      }
    }, sealedWorkbenchFixtureUrl);
    expect(response).toBe('3614');
  } finally {
    await closeOwner(page);
  }
});

test('project reads and TypeScript follow a persisted link to a global package', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await gotoHarness(page);
  await page
    .context()
    .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  const options = {
    workspaceId: 'npm-links',
    namespace: 'npm-links',
    persistence: 'required' as const,
    registryOrigin,
    npmImageUrl,
  };
  const declaration = 'export declare const value: number;';
  const source = await serveWorkspaceTypeScript(page);
  await bootOwner(page, options);
  try {
    const setup = await execLine(
      page,
      `node -e "const fs=require('fs'),dir='/usr/local/lib/node_modules/typed';fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(dir+'/index.d.ts','${declaration}');fs.symlinkSync(dir,'linked');fs.writeFileSync('main.ts','')"`,
    );
    expect(setup.exit, setup.out).toBe(0);
  } finally {
    await closeOwner(page);
  }
  await bootOwner(page, options);
  try {
    await page.evaluate(
      async ({ url, unpack, source }) => {
        const f = await import(/* @vite-ignore */ url);
        await f.writeProjectText('/scratch/unpack.cjs', unpack);
        const bytes = new Uint8Array(await (await fetch(source)).arrayBuffer());
        await f.currentProject().files.writeFile('/ts.bin', bytes, { expectedVersion: null });
      },
      { url: sealedWorkbenchFixtureUrl, unpack: UNPACK, source },
    );
    const compiler = await execLine(page, 'node unpack.cjs ts.bin node_modules/typescript');
    expect(compiler.exit, compiler.out).toBe(0);
    const result = await page.evaluate(async (url) => {
      const f = await import(/* @vite-ignore */ url);
      const files = f.currentProject().files;
      const ts = f.currentSessionTools().typescript;
      await ts.open('/main.ts', "import {value} from './linked'; const x: string = value;");
      const diagnostics = await ts.getSemanticDiagnostics('/main.ts');
      return {
        codes: diagnostics.map((d: { code: number }) => d.code),
        text: await files
          .readFile('/linked/index.d.ts')
          .then((r: { bytes: Uint8Array }) => new TextDecoder().decode(r.bytes), String),
        names: await files
          .readdir('/linked')
          .then((entries: { path: string }[]) => entries.map((e) => e.path), String),
      };
    }, sealedWorkbenchFixtureUrl);
    expect(result).toEqual({
      codes: expect.arrayContaining([2322]),
      text: declaration,
      names: ['/linked/index.d.ts'],
    });
  } finally {
    await closeOwner(page);
  }
});

test('Stop withdraws a command queued behind cold completion in the same terminal', async ({
  page,
}) => {
  await gotoHarness(page);
  const image = buildNpmImage();
  let requests = 0;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.exposeFunction('releaseNpmImage', release);
  await page.context().route('**/assets/npm.bin', async (route) => {
    requests++;
    await page.evaluate(() => window.dispatchEvent(new Event('image-requested')));
    await held;
    await route.fulfill({ body: image });
  });
  await bootOwner(page, { workspaceId: 'npm-stop-queued', registryOrigin, npmImageUrl });
  try {
    const result = await page.evaluate(async (url) => {
      const f = await import(/* @vite-ignore */ url);
      const term = f.currentProject().terminals.open();
      let output = '';
      term.attach((chunk: string) => {
        output += chunk;
      });
      const requested = new Promise<void>((resolve) =>
        window.addEventListener('image-requested', () => resolve(), { once: true }),
      );
      const completion = term.complete('np', 2).catch(String);
      await requested;
      const run = term.run('echo unexpected');
      await run.ready;
      const stopped = await run.stop().catch(String);
      await run.close().catch(() => {});
      await (window as unknown as { releaseNpmImage(): Promise<void> }).releaseNpmImage();
      const completed = await completion;
      const retry = term.run('which npm');
      await retry.exited;
      await retry.close();
      return { stopped, completed, output };
    }, sealedWorkbenchFixtureUrl);
    expect(result.stopped).toMatch(/abort/i);
    expect(result.completed).toMatchObject({
      items: [{ display: 'npm' }, { display: 'nproc' }, { display: 'npx' }],
    });
    expect(result.output).toBe('/usr/local/bin/npm\n');
    expect(requests).toBe(1);
  } finally {
    release();
    await closeOwner(page);
  }
});

test('a package.json saved half-way: npm answers for itself, node refuses, both run once it is whole', async ({
  page,
}) => {
  const node = broken.brokenPackageOracle();
  expect(node.map(({ exit }) => exit)).toEqual([1, 1, 1, 1, 0, 0, 0, 1]);
  await gotoHarness(page);
  await serveUpdateCheck(page);
  await page
    .context()
    .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await bootOwner(page, {
    workspaceId: 'npm-broken-package',
    template: 'hidden-empty',
    registryOrigin,
    npmImageUrl,
  });
  try {
    expect((await execLine(page, 'mkdir app && cd app')).exit).toBe(0);
    for (const [path, text] of Object.entries(broken.files))
      await writeOwnerFile(page, `/scratch/app/${path}`, text);
    const rifty: broken.Said[] = [];
    for (const text of broken.saves) {
      await writeOwnerFile(page, '/scratch/app/package.json', text);
      for (const line of broken.commands) {
        const { exit, out } = await execLine(page, line);
        rifty.push(broken.said(exit, out, '/home/project/app'));
      }
    }
    expect(rifty).toEqual(node);
  } finally {
    await closeOwner(page);
  }
});

test('a package installed between and inside programs is found where Node finds it', async ({
  page,
}) => {
  const node = between.installBetweenOracle();
  await gotoHarness(page);
  await serveUpdateCheck(page);
  await page
    .context()
    .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await bootOwner(page, {
    workspaceId: 'npm-install-between',
    template: 'hidden-empty',
    registryOrigin,
    npmImageUrl,
  });
  try {
    expect((await execLine(page, 'mkdir -p app/v1 app/v2 && cd app')).exit).toBe(0);
    for (const [path, text] of Object.entries(between.files))
      await writeOwnerFile(page, `/scratch/app/${path}`, text);
    const rifty: ReturnType<typeof between.installBetweenOracle> = [];
    for (const line of between.commands) {
      const { exit, out } = await execLine(page, line);
      rifty.push({ exit, said: between.said(out) });
      if (line !== 'node a.js') continue;
      const server = await execLineUntil(page, 'node serve.js', 'listening');
      expect(between.said(server.out)).toEqual(between.said(out));
    }
    expect(rifty).toEqual(node);
  } finally {
    await closeOwner(page);
  }
});
