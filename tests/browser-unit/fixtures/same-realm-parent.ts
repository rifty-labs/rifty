/** A program that starts `node` children, asked of Node and of rifty where a child runs in its parent's realm. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Page, expect } from '@playwright/test';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url)).replace(/\/$/u, '');

/** A row is printed as `ROW ["name","answer"]`. */
export type Answers = Record<string, string>;
/**
 * Also a row on the program's own output, a run each as `[[name|what came|status]]`: that host prints each write on
 * a line of its own, so line breaks are dropped. Its answer counts the runs of each `[status, what came]`.
 */
const answersOf = (stdout: string): Answers => {
  const marked: Record<string, Record<string, number>> = {};
  for (const [, name = '', came = '', status] of stdout.matchAll(
    /\[\[([^|]*)\|([^|]*)\|(\w+)\]\]/gu,
  )) {
    const answer = JSON.stringify([status, came.replaceAll('\n', '')]);
    const seen = marked[name] ?? {};
    seen[answer] = (seen[answer] ?? 0) + 1;
    marked[name] = seen;
  }
  return Object.fromEntries([
    ...Object.entries(marked).map(([name, seen]) => [name, JSON.stringify(seen)] as const),
    ...stdout
      .split('\n')
      .filter((line) => line.startsWith('ROW '))
      .map((line) => JSON.parse(line.slice(4)) as [string, string]),
  ]);
};

/** The same parent program in Node and in the Worker of a `createSandbox` without a toolchain. */
export async function bothSides(
  page: Page,
  programs: Record<string, string>,
  parent: string,
): Promise<{ node: Answers; rifty: Answers }> {
  const dir = mkdtempSync(join(tmpdir(), 'same-realm-exit-output-'));
  let node: string;
  try {
    for (const [name, body] of Object.entries(programs))
      writeFileSync(join(dir, `${name}.js`), body);
    writeFileSync(join(dir, 'parent.js'), parent);
    node = spawnSync(process.execPath, ['parent.js'], { cwd: dir, encoding: 'utf8' }).stdout;
  } finally {
    rmSync(dir, { recursive: true });
  }
  expect(node).toContain('END\n');

  await page.goto('/unit-harness.html');
  const rifty = await page.evaluate(
    async ({ root, programs, parent }) => {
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
            if (event.type !== 'stdout') return;
            out += event.chunk ?? '';
            if (out.includes('END\n')) resolve(out);
          });
        });
        for (const [name, body] of Object.entries(programs))
          await runtime.fs.writeFile(`/${name}.js`, body);
        await runtime.eval(`${parent}void 0`, { cwd: '/' });
        return await done;
      } finally {
        runtime.dispose();
      }
    },
    { root: repoRoot, programs, parent },
  );
  return { node: answersOf(node), rifty: answersOf(rifty) };
}
