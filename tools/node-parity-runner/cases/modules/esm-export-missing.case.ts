import type { ParityCase } from '../../src/types.ts';

/** A name nobody exports fails the link, also where a module only hands it on, and the file is the one without it; the whole text, with the place above. */
export default {
  setup: {
    files: {
      'b.mjs': 'export const x = 1;',
      'b.cjs': 'exports.x = 1;',
      'v1.mjs': 'export const v = 1;',
      'v2.mjs': 'export const v = 2;',
      's.mjs': "export * from './v1.mjs'; export * from './v2.mjs';",
      'from-esm.mjs': "export { missing } from './b.mjs';",
      'from-cjs.mjs': "export { missing } from './b.cjs';",
      'disputed.mjs': "export { v } from './s.mjs';",
      'mid.mjs': "export { missing } from './b.mjs';",
      'through.mjs': "import { missing } from './mid.mjs'; console.log('ran');",
      'star-mid.mjs': "export * from './b.mjs';",
      'through-star.mjs': "import { missing } from './star-mid.mjs'; console.log('ran');",
      'local-mid.mjs': "import { missing } from './b.mjs'; export { missing };",
      'through-local.mjs': "import { missing } from './local-mid.mjs'; console.log('ran');",
      'two-files.mjs': "import { first } from './b.mjs'; import './two-child.mjs';",
      'two-child.mjs': "export { second } from './v1.mjs';",
      'two-kinds.mjs': "export { handed } from './b.mjs'; import { asked } from './v1.mjs';",
      'two-children.mjs': "import './child-a.mjs'; import './child-b.mjs';",
      'child-a.mjs': "import { a } from './b.mjs';",
      'child-b.mjs': "import { b } from './b.mjs';",
      'by-local.mjs': "import { b2 as zz, a1 as b, a2 as aa } from './b.mjs';",
      'circle.mjs': "import './circle-user.mjs'; export { gone } from './b.mjs';",
      'circle-user.mjs': "import { gone } from './circle.mjs';",
      'circle-far.mjs': "import './far-user.mjs'; export { gone as mid } from './far-mid.mjs';",
      'far-user.mjs': "import { mid } from './circle-far.mjs';",
      'far-mid.mjs': "import './circle-far.mjs'; export { last as gone } from './b.mjs';",
      'ns-a.mjs': "export * as z from './b.mjs';",
      'ns-b.mjs': "import * as z from './b.mjs'; export { z };",
      'ns-c.mjs': "export * as c from './b.cjs';",
      'ns-d.mjs': "export * as c from './b.cjs';",
      'ns-all.mjs':
        "export * from './ns-a.mjs'; export * from './ns-b.mjs'; export * from './ns-c.mjs'; export * from './ns-d.mjs'; export const own = 1;",
      'ns-esm.mjs': "import { z } from './ns-all.mjs';",
      'ns-cjs.mjs': "import { c } from './ns-all.mjs';",
      'default.mjs': "import def from './b.mjs';",
      'lines.mjs': "import { x,\n\tmissing as y } from './b.cjs';",
      'cjs-names.mjs': "import d, { x as y, missing as z } from './b.cjs';",
      'cjs-string.mjs': `export { missing as 'a b' } from './b.cjs';`,
      'cjs-child.mjs': "import './from-cjs.mjs';",
      'cjs-both.mjs': "import './b.cjs'; import './from-cjs.mjs';",
      'types.ts': 'export type T = 1;',
      'no-type-word.mjs': "import { T } from './types.ts';",
      'maps.mjs': "import { missing } from './b.cjs';",
      'json.mjs': "import { nope } from './j.json' with { type: 'json' };",
      'j.json': '{"a":1}',
      'query.mjs': "import { q } from './b.mjs?x=1#h';",
      'late.mjs':
        "#!/usr/bin/env node\n/* a */ import { x } from './b.mjs'; import { 'no name' as n } from './b.mjs';",
      'good.mjs': "import { x } from './star-mid.mjs'; export default x;",
    },
  },
  code: `
const shown = ({ stack }) => stack.split('\\n    at ')[0].replace(/^file:.*[/]/, '<dir>/');
(async () => {
  for (const file of ['from-esm', 'from-cjs', 'disputed', 'through', 'through-star', 'through-local', 'two-files', 'two-kinds', 'two-children', 'by-local', 'circle', 'circle-far', 'ns-all', 'ns-esm', 'ns-cjs', 'default', 'lines', 'cjs-names', 'cjs-string', 'cjs-child', 'cjs-both', 'json', 'query', 'late', 'no-type-word', 'maps', 'good']) {
    if (file === 'maps') require('node:module').setSourceMapsSupport(true);
    if (file === 'good') require('node:module').setSourceMapsSupport(false);
    try { console.log(file, Object.keys(await import('./' + file + '.mjs')).join()); }
    catch (error) {
      console.log(file, JSON.stringify(error.message), shown(error));
    }
  }
})();
`,
} satisfies ParityCase;
