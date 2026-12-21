import { expect, test } from '@playwright/test';
import { buildSync } from 'esbuild';
import { gotoHarness } from './fixtures.ts';

test('every OPFS publication during a SQLite commit reopens intact before or after', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await gotoHarness(page);
  // A single bundle keeps dozens of cold Worker starts independent of Vite request scheduling.
  const bundle = buildSync({
    entryPoints: ['tests/browser-unit/fixtures/sqlite-cut-worker.ts'],
    format: 'esm',
    bundle: true,
    write: false,
    minify: true,
  }).outputFiles[0]!.text;
  const results = await page.evaluate(
    async ({ bundle, wasmUrl }) => {
      const url = URL.createObjectURL(new Blob([bundle], { type: 'text/javascript' }));
      const wasm = await (await fetch(wasmUrl)).arrayBuffer();
      function run(cut: number, recover: boolean) {
        const owner = new Worker(url, { type: 'module' });
        const guest = new Worker(url, { type: 'module' });
        return new Promise<{
          count: number;
          complete?: boolean;
          integrity?: unknown;
          rows?: unknown;
        }>((resolve, reject) => {
          owner.onerror = guest.onerror = (e) => reject(Error(e.message));
          owner.onmessage = guest.onmessage = ({ data }) => {
            if (data.error) reject(Error(data.error));
            else if (data.sab) guest.postMessage({ sab: data.sab, wasm, recover });
            else resolve(data);
          };
          owner.postMessage({ dir: `cut-${cut}`, cut });
        }).finally(() => {
          owner.terminate();
          guest.terminate();
        });
      }
      const all = await run(0, false);
      const rows = [];
      for (let cut = 1; cut <= all.count; cut++) {
        const stopped = await run(cut, false);
        if (stopped.complete || stopped.count !== cut) throw Error(`Missed cut ${cut}`);
        rows.push(await run(cut, true));
      }
      URL.revokeObjectURL(url);
      return rows;
    },
    {
      bundle,
      wasmUrl: `/@fs${process.cwd().replaceAll('\\', '/')}/packages/net/vendor/sql-wasm.wasm`,
    },
  );
  expect(results.length).toBeGreaterThanOrEqual(32);
  for (const [i, result] of results.entries()) {
    const after = Number(i + 1 === results.length);
    expect(result, `cut ${i + 1}`).toEqual({
      integrity: [{ integrity_check: 'ok' }],
      rows: [
        { v: 10 + after, intact: 1 },
        { v: 20 + after, intact: 1 },
      ],
    });
  }
});
