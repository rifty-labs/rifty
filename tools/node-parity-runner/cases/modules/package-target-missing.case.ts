import type { ParityCase } from '../../src/types.ts';

/** A target of `exports` or `imports` that is not there or is a directory: the code and the words, `require` and `import`. */
const FILES = {
  'package.json':
    '{"name":"self","exports":{".":"./missing.js","./dir":"./lib"},"imports":{"#no":"./missing.js","#dir":"./lib"}}',
  'lib/index.js': '1',
  'node_modules/dep/package.json': '{"name":"dep","exports":{".":"./missing.js","./dir":"./lib"}}',
  'node_modules/dep/lib/index.js': '1',
  'esm.mjs': 'export const load = (name) => import(name);',
};

export default {
  setup: { files: FILES },
  code: `
const root = __dirname;
const tell = (how, name, error) =>
  console.log(how, name, error.code, error.message.split('\\n')[0].replaceAll(root, ''), \`\${error.url}\`.replaceAll(root, ''));
module.exports = (async () => {
  const { load } = await import('./esm.mjs');
  for (const name of ['self', 'self/dir', 'dep', 'dep/dir', '#no', '#dir']) {
    try { require(name); } catch (error) { tell('require', name, error); }
    try { require.resolve(name); } catch (error) { tell('resolve', name, error); }
    await load(name).catch((error) => tell('import', name, error));
  }
})();
`,
} satisfies ParityCase;
