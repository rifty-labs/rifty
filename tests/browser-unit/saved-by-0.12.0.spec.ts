/**
 * A durable project saved by the published 0.12.0 opens here (ADR-0635). Both SDKs run on one
 * origin, hence one OPFS: this spec's server hands out the published files and passes the rest to
 * the lane's dev server. Lock mode: packuments are cut from the locks 0.12.0 wrote, so both
 * installs resolve the versions of those locks.
 */
import { readFileSync } from 'node:fs';
import { type IncomingMessage, type ServerResponse, createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import type * as HostAssets from '../../apps/playground/src/browser-unit/workbench-vite-host-assets.ts';
import {
  triggerPackument,
  twinOf,
} from '../../packages/npm-client/src/_test-fixtures/trigger-packument.mjs';
import type * as Sdk from '../../packages/workbench/src/index.ts';

const PUBLISHED = new URL('../node_modules/riftydev-workbench-0-12/dist/', import.meta.url);
const VERSIONS = ['8.0.16', '7.3.6'] as const;
const USER_EDIT = 'document.getElementById("app").textContent = "user edit";\n';
const INSTALL_STAMP = '/node_modules/.rifty-install-stamp.json';
const ISOLATED = {
  'cache-control': 'no-store',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-embedder-policy': 'require-corp',
  'cross-origin-resource-policy': 'same-origin',
  'service-worker-allowed': '/',
};

interface LockEntry {
  readonly version: string;
  readonly resolved?: string;
  readonly integrity?: string;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}

/** name → packument holding exactly the versions 0.12.0 locked. */
function lockedPackuments(): Map<string, { versions: Record<string, unknown> }> {
  const packuments = new Map<string, { versions: Record<string, unknown> }>();
  for (const version of VERSIONS) {
    const lock = JSON.parse(
      readFileSync(
        new URL(
          `../e2e/fixtures/saved-by-0.12.0/vite-${version}/package-lock.json`,
          import.meta.url,
        ),
        'utf8',
      ),
    ) as { packages: Record<string, LockEntry> };
    for (const [path, { resolved, integrity, ...manifest }] of Object.entries(lock.packages)) {
      if (resolved === undefined) continue;
      const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
      const packument = packuments.get(name) ?? { versions: {} };
      packument.versions[manifest.version] = {
        name,
        ...manifest,
        // Those locks leave out that the peers of these packages are optional.
        peerDependenciesMeta: Object.fromEntries(
          Object.keys(manifest.peerDependencies ?? {}).map((peer) => [peer, { optional: true }]),
        ),
        dist: { tarball: resolved, integrity },
      };
      packuments.set(name, {
        ...packument,
        ...{ name, 'dist-tags': { latest: manifest.version } },
      });
    }
  }
  // Nor do they name the version of what they substitute.
  for (const name of ['esbuild', 'lightningcss']) {
    const twin = packuments.get(twinOf(name)!)!;
    packuments.set(name, triggerPackument(name, { name, ...twin }));
  }
  return packuments;
}

async function publishedClient(): Promise<string> {
  const bundle = await build({
    entryPoints: [new URL('index.js', PUBLISHED).pathname],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    external: ['node:*'],
    write: false,
    logLevel: 'error',
  });
  return bundle.outputFiles[0]!.text;
}

async function serveBothSdks(lane: URL) {
  const client = await publishedClient();
  const packuments = process.env.RIFTY_REGISTRY === 'lock' ? lockedPackuments() : undefined;
  const registryRequests: string[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const { pathname } = new URL(req.url!, lane);
    if (pathname.startsWith('/published/')) {
      const file = pathname.slice('/published/'.length);
      res.writeHead(200, {
        ...ISOLATED,
        'content-type': file.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
      });
      res.end(file === 'index.js' ? client : readFileSync(new URL(`assets/${file}`, PUBLISHED)));
      return;
    }
    if (pathname.startsWith('/npm-registry/')) {
      registryRequests.push(pathname);
      if (packuments !== undefined && !pathname.includes('/-/')) {
        const name = decodeURIComponent(pathname.slice('/npm-registry/'.length));
        const packument = packuments.get(name);
        res.writeHead(packument === undefined ? 404 : 200, {
          ...ISOLATED,
          'content-type': 'application/json',
        });
        res.end(JSON.stringify(packument ?? { error: 'not_found' }));
        return;
      }
    }
    const proxied = request(
      new URL(req.url!, lane),
      { method: req.method, headers: { ...req.headers, host: lane.host } },
      (answer) => {
        res.writeHead(answer.statusCode!, answer.headers);
        answer.pipe(res);
      },
    );
    proxied.on('error', (error) => res.destroy(error));
    req.pipe(proxied);
  });
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
  return {
    origin: `http://localhost:${(server.address() as AddressInfo).port}`,
    registryRequests,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** Runs in the page, one SDK per page load. */
async function visit(input: {
  readonly sdk: 'published' | 'this tree';
  readonly viteVersion: string;
  readonly edit?: string;
  /** Type this command: README's for a lock of another catalog (the open says nothing over a tree). */
  readonly recover?: string;
}) {
  const published = (name: string) => `/published/${name}`;
  const load = async () => {
    if (input.sdk === 'published') {
      return {
        sdk: (await import(/* @vite-ignore */ published('index.js'))) as typeof Sdk,
        workers: {
          owner: published('owner-worker.js'),
          kernel: published('kernel-worker.js'),
          node: published('node-worker.js'),
          devServer: published('dev-server-worker.js'),
          typescript: published('typescript-worker.js'),
        },
        wasm: { sqlite: published('sql-wasm.wasm') },
        serviceWorker: { url: published('sw.js'), scope: '/' as const },
      };
    }
    const sdkUrl = '/src/browser-unit/workbench-public-entry.ts';
    const assetsUrl = '/src/browser-unit/workbench-vite-host-assets.ts';
    const { workbenchViteHostAssets } = (await import(
      /* @vite-ignore */ assetsUrl
    )) as typeof HostAssets;
    return {
      sdk: (await import(/* @vite-ignore */ sdkUrl)) as typeof Sdk,
      ...workbenchViteHostAssets,
      serviceWorker: { url: '/sw.js', scope: '/' as const },
    };
  };
  const { sdk, ...deployment } = await load();
  const workbench = await sdk.openWorkbench({
    deployment,
    packageAcquisition: { registryUrl: '/npm-registry' },
    storage: { persistence: 'required', namespace: 'saved-by-0-12-0' },
  });
  const project = await workbench.openProject(
    sdk.projects.vite({
      id: 'app',
      viteVersion: input.viteVersion,
      files: {
        '/index.html':
          '<!doctype html><div id="app"></div><script type="module" src="/src/main.js"></script>',
        '/src/main.js': 'document.getElementById("app").textContent = "starter";\n',
        // 0.12.0's generated config; this tree's default moved (changes/vite8-default-switch.md).
        '/vite.config.js':
          'export default {\n  server: { hmr: false },\n  optimizeDeps: { noDiscovery: true, include: [] },\n};\n',
      },
    }),
  );
  const openedHealth = workbench.health.snapshot();
  const { files } = project;
  if (input.edit !== undefined) {
    const { version } = await files.readFile('/src/main.js');
    const bytes = new TextEncoder().encode(input.edit);
    await files.writeFile('/src/main.js', bytes, { expectedVersion: version });
    await files.writeFile('/notes.md', bytes, { expectedVersion: null });
  }
  const read = async () => {
    const out: Record<string, string> = {};
    for (const path of ['/src/main.js', '/notes.md', '/package.json', '/package-lock.json'])
      out[path] = new TextDecoder().decode((await files.readFile(path)).bytes);
    return out;
  };
  const saved = await read();
  const packages = (await files.readdir('/node_modules')).map((entry) => entry.path).sort();
  const serve = async () => {
    const run = project.run();
    let out = '';
    run.terminal.attach((chunk) => {
      out += chunk;
    });
    try {
      const { url } = await run.ready;
      const response = await fetch(new URL('src/main.js', new URL(url, location.href)));
      return { served: await response.text(), out };
    } catch (error) {
      return { failed: String(error), out };
    } finally {
      await run.close();
    }
  };
  let recovery:
    | {
        command: string;
        blocked: unknown;
        named: { code: number | null; out: string };
        code: number | null;
        out: string;
        health: unknown;
      }
    | undefined;
  if (input.recover !== undefined) {
    const blocked = await serve();
    // What the refusal names first: rifty's `npm install`.
    const first = project.terminals.open();
    let firstOut = '';
    first.attach((chunk) => {
      firstOut += chunk;
    });
    const named = { code: (await first.run('npm install').exited).code, out: '' };
    await first.close();
    named.out = firstOut;
    const terminal = project.terminals.open();
    let out = '';
    terminal.attach((chunk) => {
      out += chunk;
    });
    const command = input.recover;
    const { code } = await terminal.run(command).exited;
    await terminal.close();
    // The command exits before storage has kept the tree; the notice clears once it has.
    const health = await new Promise((resolve) => {
      workbench.health.subscribe((snapshot) => {
        if (snapshot.issues.length === 0) resolve(snapshot);
      });
    });
    recovery = { command, blocked, named, code, out, health };
  }
  const preview = await serve();
  const after = await read();
  await project.close();
  await workbench.close();
  return { openedHealth, saved, packages, recovery, preview, after };
}

for (const viteVersion of VERSIONS) {
  test(`a Vite ${viteVersion} project saved by the published 0.12.0 opens with the user's files and its tree as they are, and serves after rm -f package-lock.json && npm install`, async ({
    page,
    baseURL,
  }) => {
    const both = await serveBothSdks(new URL(baseURL!));
    const open = async (input: Omit<Parameters<typeof visit>[0], 'viteVersion'>) => {
      await page.goto(`${both.origin}/unit-harness.html`);
      return await page.evaluate(visit, { ...input, viteVersion });
    };
    try {
      const old = await open({ sdk: 'published', edit: USER_EDIT });
      expect(old.openedHealth.issues).toEqual([]);
      expect(old.preview.served).toContain('user edit');

      const upgraded = await open({
        sdk: 'this tree',
        recover: 'rm -f package-lock.json && npm install',
      });
      expect(upgraded.saved).toEqual(old.after);
      // The old tree stands: the open leaves it, its claim too, and says nothing (ADR-0635,
      // Corrections 2027-01-02); the claim of another catalog vouches for nothing here.
      expect(old.packages).toContain(INSTALL_STAMP);
      expect(upgraded.packages).toEqual(old.packages);
      expect(upgraded.openedHealth).toMatchObject({ disposition: 'healthy', issues: [] });
      expect(upgraded.recovery).toMatchObject({
        command: 'rm -f package-lock.json && npm install',
        // Run installs nothing before the dev server over a tree that stands: Vite 8.0.16 serves the
        // old tree; Vite 7.3.6's stand-in for rollup of the old catalog is not here, a loud refusal
        // that names the way out.
        blocked:
          viteVersion === '8.0.16'
            ? { served: expect.stringContaining('user edit') }
            : {
                failed: expect.stringContaining('code 1'),
                out: expect.stringMatching(
                  /twin-catalogue\.rollup@4\.71\.1\.delivery.*run rifty's npm install/,
                ),
              },
        // That `npm install` names the next step, which repairs the project.
        named: {
          code: 1,
          out: expect.stringMatching(/earlier-rifty .*delete it and run npm install/),
        },
        code: 0,
        health: { disposition: 'healthy', issues: [] },
      });
      expect(upgraded.preview.served).toContain('user edit');
      expect(upgraded.after['/notes.md']).toBe(USER_EDIT);
      expect(upgraded.after['/package-lock.json']).not.toBe(old.after['/package-lock.json']);

      both.registryRequests.length = 0;
      const reopened = await open({ sdk: 'this tree' });
      expect(reopened.openedHealth.issues).toEqual([]);
      expect(reopened.saved).toEqual(upgraded.after);
      expect(reopened.preview.served).toContain('user edit');
      expect(both.registryRequests).toEqual([]);
    } finally {
      await both.close();
    }
  });
}
