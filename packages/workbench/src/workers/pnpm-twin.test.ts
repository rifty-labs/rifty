import { spawnSync } from 'node:child_process';
import { createTwinSubstitutionHook } from '@riftydev/runtime-js/internal/twin-substitution';
import { createModuleLoader } from '@riftydev/runtime-js/loader';
import { browserTwinHooks } from '@riftydev/shadow-registry/runtime/twin-triggers';
import { TWIN_CATALOGUE } from '@riftydev/shadow-registry/twins';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { invocationTwins } from './no-coi-twin-rules.ts';

const PNPM = '/project/node_modules/pnpm';
const WASM = '/twins/@pnpm/wasm';
/** `@pnpm/wasm` 12.30.1's own entry. */
const ENTRY = `#!/usr/bin/env node
import { fileURLToPath } from 'node:url'

import { runWasm } from './run.mjs'

const executable = fileURLToPath(import.meta.url)
const artifact = fileURLToPath(new URL('./pnpm.wasm', import.meta.url))
process.exitCode = await runWasm(artifact, { executable, args: [executable, ...process.argv.slice(2)] })
`;

function machine(files: Readonly<Record<string, string>> = {}) {
  const fs = new MemoryFsSync();
  const all = {
    [`${PNPM}/package.json`]:
      '{"name":"pnpm","version":"12.30.1","type":"module","scripts":{"preinstall":"node install.js"}}',
    [`${PNPM}/bin/pnpm.mjs`]: 'the launcher of the native binary',
    [`${WASM}/package.json`]: '{"name":"@pnpm/wasm","version":"12.30.1","type":"module"}',
    // As published: the scope of its programs has no name.
    [`${WASM}/dist/package.json`]: '{"private":true,"type":"module"}',
    [`${WASM}/dist/pnpm.mjs`]: ENTRY,
    ...files,
  };
  for (const [path, text] of Object.entries(all)) {
    fs.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
    fs.writeFileSync(path, new TextEncoder().encode(text));
  }
  return fs;
}

it('tells a crash of the published build with its version, status 1', () => {
  const loader = createModuleLoader(machine(), {
    cwd: '/project',
    twinSubstitution: (vfs) =>
      createTwinSubstitutionHook(vfs, {
        catalogue: TWIN_CATALOGUE,
        ...browserTwinHooks,
        ensureTwin: () => WASM,
      }),
  });
  const { id, source } = loader.resolver.resolve('pnpm/bin/pnpm.mjs', {
    fromFile: '/project/app.mjs',
    esm: true,
  });
  expect(id).toBe(`${WASM}/dist/pnpm.mjs`);
  // Run as it is, over a build that crashes as pnpm's does.
  const run = (error: string) => {
    const program = String(source)
      .replace("import { runWasm } from './run.mjs'", `const runWasm = async () => { ${error} }`)
      .replaceAll('import.meta.url', "'file:///w/dist/pnpm.mjs'")
      .replace(
        "readFileSync(new URL('../package.json', 'file:///w/dist/pnpm.mjs'), 'utf8')",
        `'{"version":"12.30.1"}'`,
      );
    return spawnSync(process.execPath, ['--input-type=module', '-e', program], {
      encoding: 'utf8',
    });
  };
  const crash = run("throw new WebAssembly.RuntimeError('memory access out of bounds')");
  expect(crash.stderr).toBe(
    'pnpm 12.30.1 crashed: memory access out of bounds in its WebAssembly build. The fault is in pnpm itself, Node has it too. What it was doing is not finished: run the command again.\n',
  );
  expect(crash.status).toBe(1);
  const both = "new Error('a worker ended'), new WebAssembly.RuntimeError('unreachable')";
  expect(run(`throw new AggregateError([${both}], 'WASM runtime failed')`).stderr).toContain(
    'pnpm 12.30.1 crashed: unreachable in',
  );
  expect(run("throw new Error('other')").stderr).toContain('Error: other');
  expect(run('return 3').status).toBe(3);
});

it('is refused by what it needs on a page without shared memory', async () => {
  for (const prepared of [
    { catalogue: [], results: [] }, // no hint of a twin
    { catalogue: TWIN_CATALOGUE.filter((rule) => rule.packageName !== 'pnpm'), results: [] },
  ]) {
    const loader = createModuleLoader(machine(), {
      cwd: '/project',
      twinSubstitution: await invocationTwins(prepared),
    });
    expect(() =>
      loader.resolver.resolve('pnpm/bin/pnpm.mjs', { fromFile: '/project/app.mjs', esm: true }),
    ).toThrow(/pnpm@12\.30\.1 .*the page is not cross-origin isolated/);
  }
});

it("replaces the installer of an installed pnpm 12, never a project's own install.js", () => {
  const PROJECT = '{"name":"pnpm","private":true,"scripts":{"preinstall":"node install.js"}}';
  const fs = machine({
    [`${PNPM}/install.js`]: '',
    '/mine/package.json': PROJECT,
    '/mine/install.js': '',
    '/fork/package.json': PROJECT.replace('"private"', '"version":"12.30.1","private"'),
    '/fork/install.js': '',
  });
  const main = (dir: string) => browserTwinHooks.mainSource(fs, `${dir}/install.js`, dir);
  expect(main(PNPM)).toContain('#!/usr/bin/env node');
  expect(main('/mine')).toBeUndefined();
  expect(main('/fork')).toBeUndefined();
});
