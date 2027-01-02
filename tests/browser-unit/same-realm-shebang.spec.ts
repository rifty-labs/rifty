import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { PARENT } from '../fixtures/same-realm-shebang/program.ts';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/u, '');

// Declared (Node's side): a same-realm child's stack reads 4 lines down, frame `anonymous`
// (`backlog/runtime-js/same-realm-child-entry-wrapper`), the `#!` and `//` files alike; here a
// file it cannot compile ends with nothing on stderr, and a program that ends in its first turn (`exit()`, a
// throw) loses both outputs (`backlog/runtime-js/same-realm-child-fatal-report-browser`); an unhandled
// rejection ends with 0 (`backlog/runtime-js/same-realm-child-after-await`).
const declared = (stdout: string): string =>
  stdout
    .replace(
      /Object\.<anonymous> \((\w+-stack\.js):(\d+)/g,
      (_, file, row) => `anonymous (${file}:${Number(row) + 4}`,
    )
    .replace(/(-sb\.js -> 1 "") SyntaxError: .*/g, '$1')
    .replace(/(-(?:exit|throw)\.js -> \d) "pre\\n" Error pre/g, '$1 ""')
    .replace(/(-reject\.js ->) 1 ("pre\\n") Error: r/g, '$1 0 $2');

// A `node` child in the realm of its parent, in the Worker of a `createSandbox` without a toolchain:
// it runs a `#!` file as Node does (B09). Parity `child_process/same-realm-shebang`.
test('a same-realm child runs a #! file as Node does', async ({ page }) => {
  const dir = mkdtempSync(join(tmpdir(), 'same-realm-shebang-'));
  let node: string;
  try {
    writeFileSync(join(dir, 'parent.js'), PARENT);
    node = spawnSync(process.execPath, ['parent.js'], { cwd: dir, encoding: 'utf8' }).stdout;
  } finally {
    rmSync(dir, { recursive: true });
  }
  expect(node).toContain('fork node_modules/.bin/tool -> 0 "ran function tool a\\n"\n');
  expect(node).toContain(
    'execFile node line2-sb.js -> 1 "" SyntaxError: Invalid or unexpected token\n',
  );
  expect(node).toContain(
    'execFile node sb-stack.js -> 0 "at Object.<anonymous> (sb-stack.js:3:13)\\n"\n',
  );
  expect(node).toContain('execFile node sb-exit.js -> 0 "pre\\n" Error pre\n');

  await page.goto('/unit-harness.html');
  const rifty = await page.evaluate(
    async ({ root, parent }) => {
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
            // Up to it: the Worker's own write adds a newline.
            const end = out.indexOf('END\n');
            if (end >= 0) resolve(out.slice(0, end + 4));
          });
        });
        await runtime.eval(`${parent}void 0`, { cwd: '/' });
        return await done;
      } finally {
        runtime.dispose();
      }
    },
    { root: repoRoot, parent: PARENT },
  );
  expect(rifty).toBe(declared(node));
});
