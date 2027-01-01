import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { CHILD, PARENT } from '../fixtures/same-realm-stdio-fstat/program.ts';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/u, '');

// A `node` child in the realm of its parent, in the Worker of a `createSandbox` without a toolchain:
// what `fs.fstat` says its fds 1 and 2 are (B08). Parity `child_process/same-realm-stdio-fstat`.
test("a same-realm child's fds 1 and 2 are what its parent gave it, as in Node", async ({
  page,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'same-realm-stdio-fstat-'));
  let node: string;
  try {
    writeFileSync(join(dir, 'child.cjs'), CHILD);
    writeFileSync(join(dir, 'parent.js'), PARENT);
    node = spawnSync(process.execPath, ['parent.js'], { cwd: dir, encoding: 'utf8' }).stdout;
  } finally {
    rmSync(dir, { recursive: true });
  }
  expect(node).toContain('== default 0\nstart isSocket 140777 / isSocket 140777\n');

  await page.goto('/unit-harness.html');
  const rifty = await page.evaluate(
    async ({ root, child, parent }) => {
      const host = (await import(
        /* @vite-ignore */ `/@fs${root}/packages/runtime-js/src/host.ts`
      )) as {
        spawnRuntime(options: { readonly workerUrl: string }): {
          readonly fs: { writeFile(path: string, data: string): Promise<void> };
          eval(code: string, options?: { readonly cwd?: string }): Promise<unknown>;
          on(handler: (event: { type: string; chunk?: string }) => void): () => void;
          dispose(): void;
        };
      };
      const runtime = host.spawnRuntime({
        workerUrl: `/@fs${root}/packages/runtime-js/src/worker-entry.ts`,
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
        await runtime.fs.writeFile('/child.cjs', child);
        await runtime.eval(`${parent}void 0`, { cwd: '/' });
        return await done;
      } finally {
        runtime.dispose();
      }
    },
    { root: repoRoot, child: CHILD, parent: PARENT },
  );
  expect(rifty).toBe(node);
});
