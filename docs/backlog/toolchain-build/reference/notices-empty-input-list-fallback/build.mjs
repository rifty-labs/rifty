// pnpm build:libs && node docs/backlog/toolchain-build/reference/notices-empty-input-list-fallback/build.mjs
// Every packed JS file of the build: with an empty list as it is, with inputs as if the list were lost.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, checkers } from './checkers.mjs';

const at = (path) => import(pathToFileURL(join(ROOT, path)).href);
const { packedPaths } = await at('tools/checks/third-party-notices.mjs');
const { bundleInputs, publishableDirs, withPackedSources } = await at(
  'tools/publishing/third-party-notices.mjs',
);
const groups = { 'empty list': [], 'with inputs': [] };
for (const dir of publishableDirs(ROOT)) {
  const packed = packedPaths(ROOT, dir);
  const all = withPackedSources(bundleInputs(ROOT, dir), packed, dir);
  for (const p of packed)
    if (/\.[cm]?js$/u.test(p) && all[p])
      groups[all[p].length ? 'with inputs' : 'empty list'].push(`${dir}/${p}`);
}
for (const [name, files] of Object.entries(groups)) {
  const text = new Map(files.map((f) => [f, readFileSync(join(ROOT, f), 'utf8')]));
  for (const [k, judge] of Object.entries(checkers)) {
    const green = files.filter((f) => judge(text.get(f)) === 'green');
    console.log(
      `${name}: ${files.length} files; ${k}: ${files.length - green.length} red, ${green.length} green`,
    );
    if (name === 'with inputs')
      for (const f of green) console.log(`  green ${f} (${text.get(f).length} B)`);
  }
}
