import type { ParityCase } from '../../src/types.ts';

/** JSON of a graph is loaded before the graph runs: what its first module sees, whose object it is. */
const files: Record<string, string> = {
  'look.cjs': `
const name = (file) => file.split('/').pop();
module.exports = (who, require) => {
  const cached = Object.keys(require.cache).map(name).filter((file) => file.endsWith('.json'));
  console.log(who, 'cached', cached.join() || 'none', cached.map((file) => {
    const module = require.cache[require.resolve('./' + file)];
    return [module.loaded, JSON.stringify(module.exports)].join(' ');
  }).join('; '));
};
`,
};
/** \`one\`: a module of its own names for each way of loading. */
const graph = (one: string) => {
  const imported = (file: string) => `'./${one}-${file}.json' with { type: 'json' }`;
  files[`${one}-a.json`] = '{"by":"file"}';
  files[`${one}-late.json`] = '{"by":"late file"}';
  files[`${one}-named.json`] = '{"by":"queried file"}';
  files[`${one}-required.json`] = '{"by":"required file"}';
  files[`${one}-first.mjs`] = `
import { createRequire } from 'node:module';
import look from './look.cjs';
const require = createRequire(import.meta.url);
look('first', require);
globalThis.held = require('./${one}-a.json');
console.log('first requires', held.by, require('./${one}-required.json').by);
held.by = 'first';
`;
  files[`${one}-neighbour.cjs`] = `
require('./look.cjs')('neighbour', require);
const a = require('./${one}-a.json');
console.log('neighbour', a === held, a.by, require('./${one}-late.json').by);
a.by += ', neighbour';
require('./${one}-late.json').by = 'neighbour';
require('./${one}-named.json').by = 'neighbour';
delete require.cache[require.resolve('./${one}-a.json')];
console.log('neighbour, dropped', require('./${one}-a.json') === held, require('./${one}-a.json').by);
`;
  files[`${one}-deep.mjs`] = `
import late from ${imported('late')};
import * as ns from ${imported('late')};
console.log('deep', late.by, ns.default === late);
export { default } from ${imported('a')};
`;
  files[`${one}.mjs`] = `
import './${one}-first.mjs';
import './${one}-neighbour.cjs';
import deep from './${one}-deep.mjs';
import a from ${imported('a')};
import named from './${one}-named.json?q' with { type: 'json' };
import required from ${imported('required')};
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
console.log('main', a === held, a === deep, a.by, a === require('./${one}-a.json'));
console.log('main', named.by, named === require('./${one}-named.json'), required.by, required === require('./${one}-required.json'));
export const done = '${one}';
`;
  files[`${one}-broken.mjs`] = `
import './${one}-first.mjs';
import ok from './${one}-ok.json' with { type: 'json' };
import bad from './${one}-bad.json' with { type: 'json' };
`;
  // `import` asks no `require.extensions`.
  files[`${one}-plain.json`] = '{"by":"plain"}';
  files[`${one}-plain.mjs`] =
    `import d from ${imported('plain')};\nconsole.log(d.by);\nexport { zz } from ${"'node:fs'"};\n`;
  files[`${one}-hooked.json`] = '{"by":"hooked"}';
  files[`${one}-hooked.mjs`] = `import d from ${imported('hooked')};\nconsole.log(d.by);\n`;
  files[`${one}-ok.json`] = '{"by":"ok"}';
  files[`${one}-bad.json`] = '{bad';
};
graph('imported');
graph('required');
// No extension: a dotfile is code.
for (const dir of ['imported', 'required']) {
  files[`${dir}/.json`] = "console.log('dotfile runs');\nmodule.exports = 42;\n";
  files[`${dir}/main.mjs`] =
    "import '../first.mjs';\nimport n from './.json';\nconsole.log(n);\nexport { n };\n";
}
files['first.mjs'] = "console.log('first runs');\n";

export default {
  kind: 'esm',
  setup: { files },
  code: `
import { createRequire } from 'node:module';
import look from './look.cjs';
const require = createRequire(import.meta.url);
await import('./imported-broken.mjs').catch((e) => console.log(e.name));
look('after a failed import()', require);
console.log((await import('./imported.mjs')).done);
try { require('./required-broken.mjs'); } catch (e) { console.log(e.name); }
look('after a failed require()', require);
console.log(require('./required.mjs').done);
const json = require.extensions['.json'];
require.extensions['.json'] = (module, file) => { console.log('hook'); json(module, file); };
await import('./imported-plain.mjs').catch((e) => console.log(e.message));
await import('./imported-hooked.mjs');
try { require('./required-plain.mjs'); } catch (e) { console.log(e.message); }
require('./required-hooked.mjs');
look('hooks', require);
require('./imported-hooked.json').by = 'required';
delete require.cache[require.resolve('./imported-hooked.json')];
console.log(require('./imported-hooked.json').by);
// Imported while \`require\` still loads it: Node reads the file itself.
let inside;
require.extensions['.json'] = (module, file) => {
  inside = import(file, { with: { type: 'json' } }).catch((e) => e);
  throw new Error('hook failed');
};
try { require('./required-bad.json'); } catch (e) { console.log(e.message); }
console.log((await inside).name);
await import('./imported/main.mjs');
console.log(require('./required/main.mjs').n);
`,
} satisfies ParityCase;
