import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/** F06: a path an `import` reads as a URL (`?query`, `#hash`) names its file and no other: no suffix, no index tried. */
const files: Record<string, string> = {
  'project/package.json': '{"type":"module"}',
  'project/config.js': 'export default "config.js";',
  'project/lib/index.js': 'export default "lib/index.js";',
  'project/a.mjs': 'export default "a.mjs";',
  'project/a.mjs.js': 'export default "a.mjs.js";',
  'project/main.mjs': `import fs from 'node:fs';
const here = import.meta.url.slice(0, import.meta.url.lastIndexOf('/'));
const text = (v) => String(v).replaceAll(here, '<url>').replaceAll(import.meta.dirname, '<dir>');
const t = (id) => import(id).then((ns) => console.log(text(id), 'ran', ns.default), (e) => console.log(text(id), e.code, text(e.message), text(e.url)));
for (const id of ['./config?t=1', './config#h', './config.js?t=1', './config.mjs?t=1', './nothing?t=1',
  './lib?t=1', './lib/?t=1', './lib#h', './lib/index?t=1', './lib/index.js?t=1']) await t(id);
await t('./a.mjs?t=1');
fs.unlinkSync(new URL('./a.mjs', import.meta.url));
await t('./a.mjs?t=2');
console.log(text(import.meta.resolve('./config?t=1')), text(import.meta.resolve('./lib?t=1')));`,
};

export default {
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  setup: { files },
  code: `${RUN_NODE}
run(['main.mjs']);`,
} satisfies ParityCase;
