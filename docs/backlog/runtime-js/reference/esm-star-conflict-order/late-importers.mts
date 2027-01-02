/**
 * From the root: `node_modules/.bin/tsx <this> <tree>`. Time of 1000 modules that import `{ a, b }` each from a
 * barrel of 2000 `export *` a side-effect import has linked: in one graph, and by an `import()` each.
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const STARS = 2000;
const IMPORTERS = 1000;
const list = (n: number, line: (i: number) => string) =>
  Array.from({ length: n }, (_, i) => line(i)).join('\n');

const files: Record<string, string> = {
  '/w/package.json': '{"type":"module"}',
  '/w/barrel.mjs': list(STARS, (i) => `export * from './leaf${i}.mjs';`),
  '/w/side.mjs': "import './barrel.mjs';",
  '/w/app.mjs': list(IMPORTERS, (i) => `import './use${i}.mjs';`),
};
for (let i = 0; i < STARS; i++)
  files[`/w/leaf${i}.mjs`] = `export const a${i} = ${i}, b${i} = ${i};`;
for (let i = 0; i < IMPORTERS; i++)
  files[`/w/use${i}.mjs`] = `import { a${i}, b${i} } from './barrel.mjs'; export default a${i};`;

const times = new Map<string, number[]>();
for (let run = 0; run < 3; run++) {
  for (const tree of process.argv.slice(2)) {
    const from = (path: string) => import(pathToFileURL(resolve(tree, 'packages', path)).href);
    const { createModuleLoader } = await from('runtime-js/src/module-loader/index.ts');
    const { MemoryFsSync } = await from('vfs/src/internal/index.ts');
    for (const how of ['one graph', 'import() each']) {
      const vfs = new MemoryFsSync();
      vfs.loadFixture(files);
      const loader = createModuleLoader(vfs, { cwd: '/w' });
      await loader.import('./side.mjs', '/w/main.mjs');
      const start = performance.now();
      if (how === 'one graph') await loader.import('./app.mjs', '/w/main.mjs');
      else for (let i = 0; i < IMPORTERS; i++) await loader.import(`./use${i}.mjs`, '/w/main.mjs');
      const key = `${tree} | ${how}`;
      times.set(key, [...(times.get(key) ?? []), Math.round(performance.now() - start)]);
    }
  }
}
for (const [key, each] of times)
  console.log(`${key} | ${each.sort((a, b) => a - b).join(', ')} ms`);
