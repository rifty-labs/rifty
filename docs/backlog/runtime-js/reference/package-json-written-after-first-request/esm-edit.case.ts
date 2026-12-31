// pnpm -s test:parity esm-edit docs/backlog/runtime-js/reference/package-json-written-after-first-request
// A typeless x.js loaded as CommonJS, rewritten to ES module text that does not parse, then mended; each by import() with a query.
import { mainHookCase } from '../../../../../tools/node-parity-runner/cases/modules/main-hook-programs.ts';

const t = "(p) => p.then((ns) => 'ran ' + JSON.stringify(ns.default), (e) => e.name)";
const program = (
  first: string,
  broken: string,
  mended: string,
) => `import fs from 'node:fs'; const t = ${t};
const x = new URL('./x.js', import.meta.url); const out = [];
fs.writeFileSync(x, ${JSON.stringify(first)});
out.push(await t(import('./x.js?1')));
fs.writeFileSync(x, ${JSON.stringify(broken)});
out.push(await t(import('./x.js?2')));
fs.writeFileSync(x, ${JSON.stringify(mended)});
out.push(await t(import('./x.js?2')));
out.push(await t(import('./x.js?3')));
console.log(out.join(' | '));`;
export default mainHookCase([['cjs-to-esm/main.mjs'], ['esm-to-esm/main.mjs']], {
  'project/cjs-to-esm/package.json': '{}',
  'project/cjs-to-esm/main.mjs': program(
    'module.exports = 1;',
    'export default {',
    'export default 2;',
  ),
  'project/esm-to-esm/package.json': '{}',
  'project/esm-to-esm/main.mjs': program(
    'export default 1;',
    'export default {',
    'export default 2;',
  ),
});
