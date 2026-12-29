import { installProcessGlobals, riftyProcess } from '@riftydev/runtime-js/builtins/process';
import { browserTwinHooks } from '@riftydev/shadow-registry/runtime/twin-triggers';
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { runNoCoiProjectCommand } from './no-coi-project-command.ts';
import { twinsAbsent } from './no-coi-twins-absent.ts';
import '@riftydev/runtime-js';

// rolldown's WASI binding shares memory with threads: without isolation, started, it waits for ever.
const NAME = '@rolldown/binding-wasm32-wasi';
const BINDING = `/project/node_modules/${NAME}/rolldown-binding.wasi.cjs`;
const REFUSED = `NotImplementedError: Not implemented: worker_threads.Worker.shared-memory (${NAME}@1.6.0 shares memory with its threads, and the page is not cross-origin isolated)`;

const nativeProcess = Object.getOwnPropertyDescriptor(globalThis, 'process');
beforeAll(() => {
  installProcessGlobals();
});
afterEach(() => {
  if (nativeProcess) Object.defineProperty(globalThis, 'process', nativeProcess);
  resetSyncMirror();
});

async function run(file: string, source: string, files: Record<string, string> = {}) {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/project', { recursive: true });
  fs.loadFixture({
    [`/project/${file}`]: source,
    [`/project/node_modules/${NAME}/package.json`]: JSON.stringify({
      ...{ name: NAME, version: '1.6.0', main: 'rolldown-binding.wasi.cjs' },
    }),
    ...files,
    [BINDING]: "console.log('started');\nmodule.exports.parse = () => {};\n",
  });
  setSyncMirror(fs);
  Object.defineProperty(globalThis, 'process', { configurable: true, value: riftyProcess });
  let [stdout, stderr] = ['', ''];
  const result = await runNoCoiProjectCommand(
    { project: { root: '/project' }, command: `node ${file}`, cwd: '/project', env: {} },
    new AbortController().signal,
    {
      fs,
      flush: async () => 'memory',
      effects: () => 'unknown',
      prepareTwins: async () => twinsAbsent,
      onOutput(chunk, stream) {
        if (stream === 'stdout') stdout += chunk;
        else stderr += chunk;
      },
    },
  );
  return { status: result.status, exitCode: result.exitCode, stdout, stderr };
}

describe('rolldown’s WASI binding without isolation', () => {
  it.each([
    ['require', 'a.cjs', `require('${NAME}');\nconsole.log('went on')`],
    ['import', 'a.mjs', `import '${NAME}';\nconsole.log('went on')`],
    ['a named import', 'a.mjs', `import { parse } from '${NAME}';\nconsole.log(parse)`],
  ])('%s ends the program by name with exit code 1', async (_, file, source) => {
    const { stderr, ...rest } = await run(file, source);
    expect(rest).toEqual({ status: 'exited', exitCode: 1, stdout: '' });
    expect(stderr).toBe(`${REFUSED}\n`);
  });

  // rolldown 1.0.3 (Vite 8.0.16) drops what its binding throws. `process.exit` is a throw here: what
  // catches it goes on to the end of its turn, the name and the code stay.
  it.each([
    ['require', 'a.cjs', `try { require('${NAME}') } catch {}\nsetInterval(() => {}, 9)`],
    ['import()', 'a.mjs', `await import('${NAME}').catch(() => {});\nsetInterval(() => {}, 9)`],
  ])('a caught %s ends it all the same', async (_, file, source) => {
    const { stderr, ...rest } = await run(file, source);
    expect(rest).toEqual({ status: 'exited', exitCode: 1, stdout: '' });
    expect(stderr).toContain(REFUSED);
  });

  it('nor does it start where the program replaced process.exit', async () => {
    const source = `process.exit = () => {};\nrequire('${NAME}');`;
    const { stdout, stderr } = await run('a.cjs', source);
    expect(stdout).toBe('');
    expect(stderr).toContain(REFUSED);
  });

  it.each([
    ['require.resolve', 'a.cjs', `console.log(require.resolve('${NAME}'))`, BINDING],
    [
      'import.meta.resolve',
      'a.mjs',
      `console.log(import.meta.resolve('${NAME}'))`,
      `file://${BINDING}`,
    ],
  ])('%s gives its path, as in Node', async (_, file, source, path) => {
    expect(await run(file, source)).toEqual({
      ...{ status: 'exited', exitCode: 0, stdout: `${path}\n`, stderr: '' },
    });
  });
});

// With isolation it runs: a match there costs a synchronous question to the owner.
it('only a page without isolation looks at the binding', () => {
  expect(browserTwinHooks.matches(BINDING, NAME)).toBe(false);
  expect(browserTwinHooks.matches(BINDING, undefined)).toBe(false);
});

describe('sharp without isolation', () => {
  const WASM = '@img/sharp-wasm32';
  const at = '/project/node_modules/@img/sharp-wasm32';
  // Where 0.33 and 0.34, then 0.35 have what `sharp.node` exports.
  it.each(['lib/sharp-wasm32.node.js', 'index.cjs'])(
    'a program that catches the refusal goes on: %s',
    async (main) => {
      const files = {
        [`${at}/package.json`]: JSON.stringify({ name: WASM, version: '0.35.6', main }),
        [`${at}/${main}`]: "console.log('started');",
      };
      const source = `try { require('${WASM}') } catch ({ name, feature, message }) { console.log(name, feature, message) }`;
      expect(await run('a.cjs', source, files)).toEqual({
        ...{ status: 'exited', exitCode: 0, stderr: '' },
        stdout: `NotImplementedError worker_threads.Worker.shared-memory Not implemented: worker_threads.Worker.shared-memory (${WASM}@0.35.6 shares memory with its threads, and the page is not cross-origin isolated)\n`,
      });
    },
  );
});
