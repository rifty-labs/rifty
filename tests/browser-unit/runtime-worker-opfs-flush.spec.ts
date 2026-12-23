import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/u, '');

// The runtime worker's fs receipt drains the OPFS store under the link view (ADR-0596): the view
// itself has no `flush`, so asking it reported `memory` and skipped the drain.
test('runtime worker on OPFS reports a flushed fs receipt', async ({ page }) => {
  await page.goto('/unit-harness.html');

  const effects = await page.evaluate(
    async ({ root, namespace }) => {
      const host = (await import(
        /* @vite-ignore */ `/@fs${root}/packages/runtime-js/src/host.ts`
      )) as {
        spawnRuntime(options: {
          readonly workerUrl: string;
          readonly storage: { readonly namespace: string; readonly persistence: 'required' };
        }): {
          readonly fs: {
            writeFile(path: string, data: string): Promise<void>;
            flush(): Promise<unknown>;
          };
          dispose(): void;
        };
      };
      const runtime = host.spawnRuntime({
        workerUrl: `/@fs${root}/packages/runtime-js/src/worker-entry.ts`,
        storage: { namespace, persistence: 'required' },
      });
      try {
        await runtime.fs.writeFile('/flush-probe.txt', 'kept');
        return await runtime.fs.flush();
      } finally {
        runtime.dispose();
      }
    },
    { root: repoRoot, namespace: `runtime-flush-${Date.now()}` },
  );

  expect(effects).toEqual({ applied: 'yes', persistence: 'flushed' });
});

// A guest stream reads the tree its own writes made, as on Node: the replica's committed store
// (ADR-0425's native proof) lags them by the gather window and the commit (ADR-0630).
test('runtime worker on OPFS: a guest stream reads the bytes the guest just wrote', async ({
  page,
}) => {
  await page.goto('/unit-harness.html');

  const read = await page.evaluate(
    async ({ root, namespace }) => {
      const host = (await import(
        /* @vite-ignore */ `/@fs${root}/packages/runtime-js/src/host.ts`
      )) as {
        spawnRuntime(options: {
          readonly workerUrl: string;
          readonly storage: { readonly namespace: string; readonly persistence: 'required' };
        }): {
          eval(code: string): Promise<unknown>;
          on(handler: (event: { type: string; chunk?: string }) => void): () => void;
          dispose(): void;
        };
      };
      const runtime = host.spawnRuntime({
        workerUrl: `/@fs${root}/packages/runtime-js/src/worker-entry.ts`,
        storage: { namespace, persistence: 'required' },
      });
      try {
        let out = '';
        const done = new Promise<string>((resolve) => {
          runtime.on((event) => {
            if (event.type !== 'stdout' && event.type !== 'stderr') return;
            out += event.chunk ?? '';
            if (out.includes('END\n')) resolve(out);
          });
        });
        await runtime.eval(`
          const fs = require('node:fs');
          const read = (path) => new Promise((resolve) => {
            let text = '';
            fs.createReadStream(path, 'utf8')
              .on('data', (chunk) => { text += chunk; })
              .on('end', () => resolve(text))
              .on('error', (error) => resolve(error.code));
          });
          fs.writeFileSync('/old.txt', 'old');
          (async () => {
            await read('/old.txt');
            fs.writeFileSync('/old.txt', 'new');
            fs.writeFileSync('/fresh.txt', 'fresh');
            console.log(JSON.stringify([await read('/old.txt'), await read('/fresh.txt')]));
            console.log('END');
          })();
        `);
        return await done;
      } finally {
        runtime.dispose();
      }
    },
    { root: repoRoot, namespace: `runtime-stream-${Date.now()}` },
  );

  expect(read).toContain('["new","fresh"]');
});
