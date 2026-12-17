import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness } from './fixtures.ts';

// #907: the page's frames to the Service Worker are held from the port's goodbye on, so a fetch
// meets the order a loaded browser gave once: the server is closed, the Service Worker not told.
test('[fault: observable-order] a preview request that overtakes the goodbye of a closed project is answered', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await gotoHarness(page);

  const result = await page.evaluate(
    async (lockFile) => {
      type Preview = { readonly port: number; readonly url: string };
      type Run = { readonly ready: Promise<Preview> };
      type Project = { run(): Run; close(): Promise<void> };
      type Workbench = {
        openProject(definition: unknown): Promise<Project>;
        close(): Promise<void>;
      };
      const load = (url: string) => import(/* @vite-ignore */ url);
      const { openWorkbench, projects } = (await load(
        '/src/browser-unit/workbench-public-entry.ts',
      )) as {
        openWorkbench(options: unknown): Promise<Workbench>;
        projects: { vite(options: unknown): unknown };
      };
      const { workbenchViteHostAssets: assets } = await load(
        '/src/browser-unit/workbench-vite-host-assets.ts',
      );

      const nativePost = ServiceWorker.prototype.postMessage;
      const held: { readonly type: unknown; send(): void }[] = [];
      let armed = false;
      let holding = false;
      let wake = (): void => {};
      ServiceWorker.prototype.postMessage = function (
        this: ServiceWorker,
        message: { readonly type?: unknown },
        transfer?: Transferable[],
      ) {
        const send = (): void => nativePost.call(this, message, transfer ?? []);
        holding ||= armed && message.type === 'rifty:preview:goodbye';
        if (!holding) return send();
        held.push({ type: message.type, send });
        wake();
      } as typeof nativePost;
      const until = async (predicate: () => boolean): Promise<void> => {
        while (!predicate()) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      };
      const answer = async (url: string): Promise<string> => {
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), 10_000);
        try {
          const response = await fetch(url, { cache: 'no-store', signal: abort.signal });
          return `${String(response.status)} ${await response.text()}`;
        } catch (error) {
          return abort.signal.aborted ? 'no answer' : String(error);
        } finally {
          clearTimeout(timer);
        }
      };

      const workbench = await openWorkbench({
        deployment: {
          workers: assets.workers,
          serviceWorker: { url: '/sw.js', scope: '/' },
          wasm: assets.wasm,
          previewProbeTimeoutMs: 30_000,
        },
        packageAcquisition: { registryUrl: '/npm-registry' },
        storage: { persistence: 'ephemeral' },
      });
      try {
        const project = await workbench.openProject(
          projects.vite({
            id: 'browser-unit-request-after-close',
            viteVersion: '7.3.6',
            files: { '/index.html': '<!doctype html><h1>live</h1>', ...lockFile },
          }),
        );
        const { port, url } = await project.run().ready;
        const live = (await answer(url)).slice(0, 3);

        armed = true;
        let closed = false;
        const closing = project.close().then(() => {
          closed = true;
          wake();
        });
        // close() aborts the withdrawal's own control proof, then owes a second one.
        const pings = (): number => held.filter(({ type }) => type === '__rifty_sw_ping__').length;
        await until(() => closed || pings() === 2);
        const closedBeforeGoodbye = closed;
        const overtaking = await answer(url);

        armed = false;
        holding = false;
        for (const frame of held.splice(0)) frame.send();
        await closing;
        const lost = `503 No client to serve preview port ${String(port)}`;
        return {
          live,
          closedBeforeGoodbye,
          overtaking: overtaking === lost ? 'no client' : overtaking,
          afterClose: (await answer(url)).slice(0, 3),
        };
      } finally {
        ServiceWorker.prototype.postMessage = nativePost;
        await workbench.close();
      }
    },
    registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev'),
  );

  expect(result).toEqual({
    live: '200',
    closedBeforeGoodbye: false,
    overtaking: 'no client',
    afterClose: '503',
  });
});
