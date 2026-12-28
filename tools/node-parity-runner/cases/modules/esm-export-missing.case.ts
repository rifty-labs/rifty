import type { ParityCase } from '../../src/types.ts';

/** A name nobody exports fails the link, also where a module only hands it on, and the file is the one without it. */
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
      'good.mjs': "import { x } from './star-mid.mjs'; export default x;",
    },
  },
  code: `
(async () => {
  for (const file of ['from-esm', 'from-cjs', 'disputed', 'through', 'through-star', 'through-local', 'two-files', 'two-kinds', 'two-children', 'good']) {
    try { console.log(file, Object.keys(await import('./' + file + '.mjs')).join()); }
    catch (error) {
      const [, asked] = /module '(?:.*[/])?([^'/]+)'/.exec(error.message) ?? [];
      console.log(file, error.name, asked, /(?:name|named|export) '(\\w+)'/.exec(error.message)?.[1]);
    }
  }
})();
`,
} satisfies ParityCase;
