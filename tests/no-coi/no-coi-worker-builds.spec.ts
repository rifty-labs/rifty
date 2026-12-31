// Builds that work in threads (ADR-0747): SvelteKit 2 analyses and prerenders its server in
// `worker_threads`, `@rollup/plugin-terser` minifies there. Same output and same files as native Node.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { report, runsInNode, toFiles } from '../browser-unit/native-project.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
const SCENARIO = 'nocoi-worker-builds';

const FILES = {
  'vite.config.js': `import { sveltekit } from '@sveltejs/kit/vite';
export default { plugins: [sveltekit()] };
`,
  // A fixed version: Kit's default is the time of the build.
  'svelte.config.js': `import adapter from '@sveltejs/adapter-static';
export default { kit: { adapter: adapter(), version: { name: 'fixed' } } };
`,
  'src/app.html':
    '<!doctype html><html><head>%sveltekit.head%</head><body><div>%sveltekit.body%</div></body></html>\n',
  'src/routes/+layout.js': 'export const prerender = true;\n',
  'src/routes/+page.js': "export const load = () => ({ made: ['a', 'b'].join('+') });\n",
  'src/routes/+page.svelte':
    '<script>let { data } = $props(); let n = $state(1);</script>\n<h1>{data.made}</h1><button onclick={() => (n += 1)}>{n}</button><a href="/about">about</a>\n<style>h1 { color: red }</style>\n',
  'src/routes/about/+page.svelte': '<h1>about</h1>\n',
  'page.config.js': `import terser from '@rollup/plugin-terser';
export default { root: 'page', plugins: [terser()], build: { minify: false, outDir: '../page-dist' } };
`,
  'page/index.html':
    '<!doctype html><html><body><script type="module" src="./main.js"></script></body></html>\n',
  'page/main.js': `import('./lazy.js').then(({ shout }) => { document.body.textContent = shout('threads'); });
export const spoken = (someone) => { const greeting = 'hello ' + someone; return greeting; };
console.log(spoken('terser'));
`,
  'page/lazy.js':
    'export const shout = (text) => { const louder = text.toUpperCase(); return louder; };\n',
  'tree.cjs': `const fs = require('node:fs');
for (const name of fs.readdirSync(process.argv[2], { recursive: true }).sort()) {
  const path = process.argv[2] + '/' + name;
  if (fs.statSync(path).isFile()) console.log(name, require('node:crypto').createHash('sha256').update(fs.readFileSync(path)).digest('hex'));
}
`,
};
const LINES = [
  'npm run build:page',
  'node tree.cjs page-dist',
  'npm run build',
  'node tree.cjs build',
];

test('SvelteKit 2 and a terser plugin build the files native Node builds', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const files: Record<string, string> = {
    ...FILES,
    ...registryLockFile('package-lock.json', SCENARIO),
    'package.json': await readFile(
      join(root, 'tests/registry-locks', SCENARIO, 'package.json'),
      'utf8',
    ),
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
        const project = sandbox.project({ root: '/builds' });
        for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
        const install = await project.run('npm install').completion;
        const runs = [];
        for (const line of lines) {
          const { exitCode } = await project.run(line).completion;
          const out = await project.fs.readFile('out.txt', 'utf8');
          runs.push({ exitCode, out, err: await project.fs.readFile('err.txt', 'utf8') });
        }
        return { install, runs, coi: crossOriginIsolated };
      } finally {
        sandbox.dispose();
      }
    },
    { root, files, lines: LINES.map(toFiles) },
  );
  expect(observed.coi).toBe(false);
  expect(observed.install, observed.install.stderr).toMatchObject({ exitCode: 0 });
  // vite-plugin-svelte tells the time of day in front of a warning.
  const timeless = (text: string) => text.replace(/^\d+:\d\d:\d\d [AP]M /gm, '');
  const native = (await inNode).map((run) => ({ ...run, err: run.err.map(timeless) }));
  expect(native.map(({ exit }) => exit)).toEqual([0, 0, 0, 0]);
  expect(native[3]?.out).toContain('about.html');
  expect(
    observed.runs.map(({ exitCode, out, err }, index) =>
      report(LINES[index] ?? '', exitCode, out, timeless(err), '/builds'),
    ),
  ).toEqual(native);
});
