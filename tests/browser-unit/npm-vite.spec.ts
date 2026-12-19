import { expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';
import { withRegistry } from './fixtures/npm-express/oracle.ts';
import { setup } from './fixtures/npm-express/scenario.ts';
import {
  checkViteOutput,
  files,
  origin,
  outputs,
  serveViteRegistry,
} from './fixtures/npm-express/vite.ts';

test('original npm installs Vite 7, builds TypeScript and serves the app in Workbench', async ({
  page,
}) => {
  test.setTimeout(240000);
  await withRegistry(
    (_req, res) => res.writeHead(404).end(),
    async (dir) => {
      const input = await setup(page, dir);
      const hits = await serveViteRegistry(page);
      await gotoHarness(page);
      await bootOwner(page, {
        workspaceId: 'npm-vite',
        publicProjectRoot: '/scratch',
        template: 'hidden-empty',
        registryOrigin: origin,
        persistence: 'ephemeral',
      });
      const run = async (line: string) => {
        const r = await execLine(page, line);
        expect(r.exit, r.out).toBe(0);
        return r.out;
      };
      try {
        await page.evaluate(
          async ({ url, unpack, fixtureUrl }) => {
            const f = await import(/* @vite-ignore */ fixtureUrl);
            await f.writeProjectText('/scratch/unpack.cjs', unpack);
            const body = new Uint8Array(await (await fetch(url)).arrayBuffer());
            await f.currentProject().files.writeFile('/npm.bin', body, { expectedVersion: null });
          },
          { ...input, fixtureUrl: sealedWorkbenchFixtureUrl },
        );
        await run('node unpack.cjs npm.bin /tmp/npm');
        await page.evaluate(
          async ({ fixtureUrl, files }) => {
            const f = await import(/* @vite-ignore */ fixtureUrl);
            for (const [name, text] of Object.entries(files))
              await f.writeProjectText(`/scratch/app/${name}`, text);
          },
          { fixtureUrl: sealedWorkbenchFixtureUrl, files },
        );
        await run('cd /scratch/app && node /tmp/npm/bin/npm-cli.js install vite@7');
        expect(hits).toContain('/esbuild-wasm/-/esbuild-wasm-0.28.2.tgz');
        expect(await run('cd /scratch/app && node node_modules/.bin/esbuild --version')).toContain(
          '0.28.2',
        );
        await run('cd /scratch/app && node node_modules/.bin/vite build');
        const built = await page.evaluate(
          async ({ fixtureUrl, outputs }) => {
            const f = await import(/* @vite-ignore */ fixtureUrl);
            return Object.fromEntries(
              await Promise.all(
                Object.entries(outputs).map(async ([key, path]) => {
                  const read = await f.readProjectText(`/scratch/app/${path}`);
                  if (!read.ok) throw Error(read.error);
                  return [key, read.text];
                }),
              ),
            );
          },
          { fixtureUrl: sealedWorkbenchFixtureUrl, outputs },
        );
        checkViteOutput(built, hits);
        const server = await page.evaluateHandle(async (fixtureUrl) => {
          const f = await import(/* @vite-ignore */ fixtureUrl);
          const terminal = f.currentProject().terminals.open();
          let log = '';
          terminal.attach((chunk: string) => {
            log += chunk;
          });
          const previews = f.currentSessionTools().previews;
          const ready = new Promise<string>((resolve) =>
            previews.subscribe((entries: { port: number; url: string }[]) => {
              const live = entries.find((entry) => entry.port === 5174);
              if (live) resolve(live.url);
            }),
          );
          const run = terminal.run(
            'cd /scratch/app && node node_modules/.bin/vite --host 127.0.0.1 --port 5174 --strictPort',
          );
          const url = await Promise.race([
            ready,
            run.exited.then(() => {
              throw Error(log);
            }),
          ]);
          const frame = document.createElement('iframe');
          frame.src = url;
          document.body.append(frame);
          return run;
        }, sealedWorkbenchFixtureUrl);
        try {
          await expect(page.frameLocator('iframe').locator('#app')).toHaveText('built 42', {
            timeout: 30000,
          });
        } finally {
          await server.evaluate(async (run) => {
            await run.stop();
            await run.close();
          });
        }
      } finally {
        await closeOwner(page);
      }
    },
  );
});
