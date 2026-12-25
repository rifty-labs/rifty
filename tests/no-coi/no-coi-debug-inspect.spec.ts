// ADR-0663: `util.inspect` through `debug` and `console.log` prints native Node's bytes.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  DEBUG_INSPECT_LOCK,
  DEBUG_INSPECT_MAIN,
  DEBUG_INSPECT_OUTPUT,
} from '../e2e/fixtures/debug-inspect.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const exec = promisify(execFile);
const root = process.cwd().replaceAll('\\', '/');

test('an order printed by debug and console.log reads as in native Node', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const files: Record<string, string> = {
    'package.json': await readFile(
      join(root, 'tests/registry-locks', DEBUG_INSPECT_LOCK, 'package.json'),
      'utf8',
    ),
    'main.js': DEBUG_INSPECT_MAIN,
    ...registryLockFile('package-lock.json', DEBUG_INSPECT_LOCK),
  };

  const cwd = await mkdtemp(join(tmpdir(), 'rifty-debug-inspect-'));
  try {
    for (const [file, text] of Object.entries(files)) await writeFile(join(cwd, file), text);
    const flags = ['--no-audit', '--no-fund', '--ignore-scripts', '--cache', join(cwd, '.npm')];
    await exec('npm', ['install', ...flags, '--registry', `${baseURL}/npm-registry/`], { cwd });
    const native = await exec(process.execPath, ['main.js'], {
      cwd,
      env: { PATH: process.env.PATH }, // without Playwright's FORCE_COLOR
    });
    expect(native).toEqual({ stdout: DEBUG_INSPECT_OUTPUT, stderr: '' });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }

  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, files }) => {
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
        const project = sandbox.project({ root: '/debug-inspect' });
        for (const [file, text] of Object.entries(files)) await project.fs.writeFile(file, text);
        const install = await project.run('npm install').completion;
        const run = await project.run('node main.js').completion;
        return { coi: crossOriginIsolated, install, run };
      } finally {
        sandbox.dispose();
      }
    },
    { root, files },
  );
  expect(observed.coi).toBe(false);
  expect(observed.install, observed.install.stderr).toMatchObject({ exitCode: 0 });
  expect(observed.run, observed.run.stderr).toMatchObject({
    status: 'exited',
    exitCode: 0,
    stdout: DEBUG_INSPECT_OUTPUT,
  });
});

// Node's REPL writer: the defaults and `showProxy`. The browser's own classes (`URL`) and fetch's too.
test('a value of runtime.eval prints as in the REPL of native Node', async ({ page }) => {
  const sources = [
    '({ name: "rifty", list: Array.from({ length: 30 }, (_, i) => i), nested: { a: { b: { c: 1 } } } })',
    '[new Proxy({ a: 1 }, {}), "it\'s", 10n, Symbol("s"), null]',
    'Object.assign(new RangeError("m"), { stack: "RangeError: m", code: "E" })',
    '[new URL("http://u:p@a.b/c?d=1#e"), new URLSearchParams("a=1&b=2")]',
    'require("node:util").format("%o", new URL("http://u:p@a.b:81/c?d=1#e"))',
    'new URLSearchParams("a=1").keys()',
    // Node's own fields, not the program's getters, make `Symbol(context)`.
    '(() => { class U extends URL { get password() {} get href() { return "x"; } } return require("node:util").inspect(new U("http://u:p@a.b/"), { showHidden: true }); })()',
    '[new (class extends URL {})("http://a/"), Object.assign(new URL("http://a/"), { constructor: 1 })]',
    '[new Headers({ a: "1", "x-b": "2" }), new Response(null, { status: 201 }).headers]',
    '[Buffer.from("hi"), new Map([[1, new Set([2])]]), class K {}, new Uint8Array(2)]',
    '(() => { const { Console } = console; return [console instanceof Console, new console.Console({ write() {} }) instanceof Console, Console === require("node:console").Console, Console.name]; })()',
    '"text"',
  ];
  const print = `const { writer } = require('node:repl');
    for (const source of ${JSON.stringify(sources)}) console.log(writer((0, eval)(source)));`;
  const native = await exec(process.execPath, ['-e', `globalThis.Buffer = Buffer; ${print}`], {
    env: { PATH: process.env.PATH },
  });
  await page.goto('/no-coi-harness.html');
  const stdout = await page.evaluate(
    async ({ root, sources }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        workerUrl: `/@fs${root}/packages/runtime-js/src/worker-entry.ts`,
      });
      let text = '';
      sandbox.runtime.on((event: { type: string; chunk: string }) => {
        if (event.type === 'stdout') text += event.chunk;
      });
      try {
        for (const source of sources) await sandbox.runtime.eval(source);
        return text;
      } finally {
        sandbox.dispose();
      }
    },
    { root, sources },
  );
  // Declared (compat process.md): JS cannot read an iterator without using it up.
  const declared = native.stdout.replace("Iterator { 'a' }", 'Iterator { <items unknown> }');
  expect(declared).not.toBe(native.stdout);
  expect(stdout).toBe(declared);
});
