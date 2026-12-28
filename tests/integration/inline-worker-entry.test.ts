import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { build } from 'esbuild';
import { afterAll, describe, expect, it } from 'vitest';
import { entryFaults } from '../../tools/checks/no-coi-worker-entry.mjs';
import {
  ONE_FILE_WORKER_ENTRIES,
  inlineWorkerEntry,
  inlinedEntry,
} from '../../tools/publishing/inline-worker-entry.mjs';

/**
 * A Worker entry built as one file (`tools/publishing/inline-worker-entry.mjs`, ADR-0622
 * 2026-12-28): its static imports inlined, its `import()`s left as written; what it inlines may
 * import nothing, or the outer build's graph would be copied into the entry.
 */
const dir = mkdtempSync(join(tmpdir(), 'inline-worker-entry-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const file = (name: string, text: string) => {
  writeFileSync(join(dir, name), text);
  return join(dir, name);
};

describe('a Worker entry built as one file', () => {
  it("stock's no-COI entry: the dispatch inline, no import, no export, the two import()s as written", async () => {
    const [entry] = ONE_FILE_WORKER_ENTRIES;
    const { contents } = await inlinedEntry(resolve(entry!));
    const code = contents.replace(/\/\/# sourceMappingURL=.*$/mu, '');
    expect(code).toContain('rifty-no-coi-node-child/v1');
    expect(code).not.toMatch(/^\s*(?:import|export)\b/mu);
    expect(
      [...code.matchAll(/import\(\s*["']([^"']+)["']\s*\)/gu)].map(([, path]) => path),
    ).toEqual(['./no-coi-child-entry.ts', './no-coi-toolchain-owner.ts']);
  });

  it("the outer build's source map names the entry's sources by their own paths", async () => {
    const [entry] = ONE_FILE_WORKER_ENTRIES;
    const outdir = join(dir, 'out');
    const { outputFiles } = await build({
      entryPoints: [resolve(entry!)],
      outdir,
      bundle: true,
      splitting: true,
      format: 'esm',
      sourcemap: true,
      write: false,
      logLevel: 'silent',
      external: ['./no-coi-child-entry.ts', './no-coi-toolchain-owner.ts'],
      plugins: [inlineWorkerEntry()],
    });
    const map = outputFiles.find(({ path }) => path.endsWith('no-coi-toolchain-worker.js.map'));
    const { sources } = JSON.parse(map!.text) as { sources: string[] };
    expect(sources.map((source) => resolve(outdir, source)).sort()).toEqual([
      resolve(dirname(entry!), 'no-coi-toolchain-worker.ts'),
      resolve(dirname(entry!), 'no-coi-worker.ts'),
    ]);
  });

  it('throws naming a static input that imports a module', async () => {
    file('leaf.ts', 'export const leaf = 1;\n');
    file('middle.ts', "import { leaf } from './leaf.ts';\nexport const middle = () => leaf;\n");
    const entry = file('entry.ts', "import { middle } from './middle.ts';\nmiddle();\n");
    await expect(inlinedEntry(entry)).rejects.toThrow(
      /inlines only modules that import nothing.*middle\.ts/u,
    );
  });

  it("a bare import its package's sideEffects drops is an error, not silence", async () => {
    mkdirSync(join(dir, 'pure'));
    file('pure/package.json', '{ "sideEffects": false }');
    file('pure/effect.ts', "console.log('effect');\n");
    const entry = file('bare.ts', "import './pure/effect.ts';\n");
    await expect(inlinedEntry(entry)).rejects.toThrow(/marked as having no side effects/u);
  });

  it('leaves `process.env.NODE_ENV` to the outer build', async () => {
    const entry = file('mode.ts', 'console.log(process.env.NODE_ENV);\n');
    expect((await inlinedEntry(entry)).contents).toContain('process.env.NODE_ENV');
  });

  it('throws naming an export of the entry', async () => {
    const entry = file('exporting.ts', 'export const start = () => import("./leaf.ts");\n');
    await expect(inlinedEntry(entry)).rejects.toThrow(/export start/u);
  });
});

describe('check:no-coi-worker-entry', () => {
  it('names what a published entry must not do', () => {
    file('beside.js', '');
    expect(entryFaults(file('good.js', "import('./beside.js');"))).toEqual([]);
    expect(entryFaults(file('emptied.js', '1;'))).toEqual(['no import(): it starts neither realm']);
    expect(
      entryFaults(
        file(
          'bad.js',
          "import './beside.js'; export const a = 1; import('beside.js'); import('./gone.js');",
        ),
      ),
    ).toEqual([
      'import-statement ./beside.js',
      'export a',
      'import() of beside.js, not a file of its dist',
      'import() of ./gone.js, not a file of its dist',
    ]);
  });
});
