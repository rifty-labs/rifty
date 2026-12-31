import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/u, '');

// A `node` child in the realm of its parent, in the Worker of a `createSandbox` without a toolchain.
// In the browser and not in the parity runner: on a Node host a turn of the loop comes ahead of the
// timers whatever waits before it, and the patched `then` runs the ticks first, so both stay green there.
const AGAIN = `
  let n = 0;
  process.on('beforeExit', () => {
    console.log('beforeExit ' + ++n);
    if (n === 1) setTimeout(() => console.log('timer'), 0);
  });
`;
const rows = [
  { name: 'two children at once', count: 2, work: '', child: AGAIN },
  {
    name: 'a request of the parent',
    count: 1,
    work: `require('fs').stat('child.js', () => {});`,
    child: AGAIN,
  },
  {
    name: 'a tick against a promise job',
    count: 1,
    work: '',
    child: `
      let flushed = false;
      process.once('beforeExit', () => {
        Promise.resolve().then(() => {
          console.log('then ' + flushed);
          process.exitCode = flushed ? 5 : 9;
        });
        process.nextTick(() => {
          flushed = true;
        });
      });
    `,
  },
];

for (const { name, count, work, child } of rows)
  test(`a same-realm child's beforeExit is Node's: ${name}`, async ({ page }) => {
    const parent = `(async () => {
      const cp = require('child_process');
      const run = () => new Promise((resolve) => {
        const child = cp.spawn('node', ['child.js']);
        let out = '';
        child.stdout.on('data', (chunk) => { out += chunk; });
        child.on('close', (code) => resolve(JSON.stringify([out, code])));
        ${work}
      });
      for (let round = 0; round < 5; round++)
        for (const line of await Promise.all(Array.from({ length: ${count} }, run))) console.log(line);
      console.log('END');
    })();`;

    const dir = mkdtempSync(join(tmpdir(), 'same-realm-before-exit-'));
    let node: string;
    try {
      writeFileSync(join(dir, 'child.js'), child);
      writeFileSync(join(dir, 'parent.js'), parent);
      node = spawnSync(process.execPath, ['parent.js'], { cwd: dir, encoding: 'utf8' }).stdout;
    } finally {
      rmSync(dir, { recursive: true });
    }
    expect(node).toContain('END\n');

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
          await runtime.fs.writeFile('/child.js', child);
          await runtime.eval(`${parent}void 0`, { cwd: '/' });
          return await done;
        } finally {
          runtime.dispose();
        }
      },
      { root: repoRoot, child, parent },
    );
    expect(rifty).toBe(node);
  });
