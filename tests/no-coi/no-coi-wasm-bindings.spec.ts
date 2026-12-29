/** Packages that declare a WebAssembly build and do not list it, on a page without isolation as in native Node. */
import { report, runsInNode } from '../browser-unit/native-project.ts';
import { WASM_BINDING_LINES, wasmBindingFiles } from '../fixtures/wasm-bindings.ts';
import { expect, test } from './fixtures/test.ts';

test('no-COI: knip and argon2 run on the build npm leaves out, and the lock is npm’s', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const files = wasmBindingFiles();
  const expected = await runsInNode(files, WASM_BINDING_LINES, baseURL);
  const root = process.cwd().replaceAll('\\', '/');
  await page.goto('/no-coi-harness.html');
  const { coi, install, ends } = await page.evaluate(
    async ({ root, files, lines }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          registryUrl: '/npm-registry',
        },
      });
      try {
        const project = sandbox.project({ root: '/wasm-bindings' });
        for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
        const install = await project.run('npm install').completion;
        const ends: { exit: number; out: string; err: string }[] = [];
        for (const line of lines) {
          const { exitCode, stdout, stderr } = await project.run(line).completion;
          ends.push({ exit: exitCode ?? -1, out: stdout, err: stderr });
        }
        return {
          coi: crossOriginIsolated,
          install: { exit: install.exitCode, out: install.stdout + install.stderr },
          ends,
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root, files, lines: [...WASM_BINDING_LINES] },
  );
  expect(coi).toBe(false);
  expect(install.exit, install.out).toBe(0);
  // One without threads, where the package has it.
  expect(install.out).toContain('@oxc-parser/binding-wasm32-wasip1@');
  const runs = WASM_BINDING_LINES.map((line, index) => {
    const { exit, out, err } = ends[index]!;
    return report(line, exit, out, err, '/wasm-bindings');
  });
  expect(runs).toEqual(expected);
});
