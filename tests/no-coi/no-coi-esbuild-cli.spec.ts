// The esbuild command without cross-origin isolation: an npm script, `npx`, `.bin` and a child of a program
// give what native esbuild gives in Node.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { report, runsInNode, toFiles } from '../browser-unit/native-project.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
const LOCK = 'nocoi-esbuild-cli';
const LINES = [
  'npm run --silent build',
  'cat dist/out.js dist/out.js.map',
  'npx esbuild index.ts --minify --target=es2017',
  'node_modules/.bin/esbuild --version',
  "echo 'let x: number = 2; console.log(x)' | npx esbuild --loader=ts",
  // Input it does not read is for who reads next.
  'while read -r f; do npx esbuild $f; done < list; while read -r f; do node_modules/.bin/esbuild $f; done < list',
  '{ npx esbuild --version; cat; } < list',
  'npx esbuild bad.ts --bundle --outfile=dist/bad.js',
  'npx esbuild --nope',
  'node child.cjs',
  // What the command changes of its process stays there.
  'node after.cjs',
];
const FILES = {
  'index.ts': `import { sum } from './sum';
import data from './data.json';
enum Color { Red = 'red' }
export const answer: number = sum(data.a, data.b ?? 0);
console.log(answer, Color.Red, import.meta.url.length > 0);
`,
  'sum.ts':
    'export const sum = (a: number, b: number): number => a + b;\nexport const unused = 1;\n',
  list: 'sum.ts\nindex.ts\n',
  'data.json': '{ "a": 40, "b": 2 }',
  'bad.ts': "import './none';\nlet = = 1;\n",
  'child.cjs': `const { execFile } = require('node:child_process');
const args = ['index.ts', '--bundle', '--format=cjs', '--log-level=error'];
execFile('node_modules/.bin/esbuild', args, (error, stdout, stderr) => console.log(error?.code, stdout, stderr));`,
  'after.cjs':
    "console.log(typeof process.env.HOME, typeof globalThis.fs, /stdout/.test(require('node:fs').write));",
};

test('esbuild runs as a command and writes what it writes in Node', async ({ page, baseURL }) => {
  test.setTimeout(180_000);
  const files: Record<string, string> = {
    ...registryLockFile('package-lock.json', LOCK),
    'package.json': await readFile(
      join(root, 'tests/registry-locks', LOCK, 'package.json'),
      'utf8',
    ),
    ...FILES,
  };
  const inNode = runsInNode(files, LINES, baseURL);
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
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
        const project = sandbox.project({ root: '/cli' });
        for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
        const install = await project.run('npm install').completion;
        const runs = [];
        for (const line of lines) {
          const { exitCode } = await project.run(line).completion;
          const out = await project.fs.readFile('out.txt', 'utf8');
          runs.push({ exitCode, out, err: await project.fs.readFile('err.txt', 'utf8') });
        }
        const serve = await project.run('npx esbuild --serve=8123 --servedir=dist').completion;
        return { install, runs, serve, isolated: crossOriginIsolated };
      } finally {
        sandbox.dispose();
      }
    },
    { root, files, lines: LINES.map(toFiles) },
  );
  expect(observed.isolated).toBe(false);
  expect(observed.install, observed.install.stderr).toMatchObject({ exitCode: 0 });
  const native = await inNode;
  expect(native.map(({ exit }) => exit)).toEqual([0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0]);
  expect(
    observed.runs.map(({ exitCode, out, err }, i) =>
      report(LINES[i] ?? '', exitCode, out, err, '/cli'),
    ),
  ).toEqual(native);
  // esbuild's own: its WebAssembly build has no server.
  expect(observed.serve).toMatchObject({ exitCode: 1 });
  expect(observed.serve.stderr).toContain(
    'The "serve" API is not supported when using WebAssembly',
  );
});
