import type { ParityCase } from '../../src/types.ts';

const FOLDER = 'project/a b é';

/**
 * Frames of a module whose path holds a space and a letter outside ASCII: its escaped URL; the path
 * for CommonJS; a load hook's own URL as it is.
 */
export default {
  code: `import('./${FOLDER}/m.mjs').catch((e) => console.log(e.message));`,
  expected: /a%20b%20%C3%A9\/m\.mjs:3:/,
  setup: {
    files: {
      [`${FOLDER}/m.mjs`]: String.raw`import c from './c 50.cjs';
const short = (text) => text.trim().replace(/(file:\/\/)?\/.*project/, '$1<P>');
const f = () => new Error('x'); const at = (e) => e.stack.split('\n').slice(1, 3).map(short).join(' | ');
console.log(at(f()), at(c()));
const before = Error.prepareStackTrace; Error.prepareStackTrace = (e, sites) => sites;
const [site] = f().stack; Error.prepareStackTrace = before;
console.log(short(site.getFileName()), site.getLineNumber(), site.getColumnNumber(), short(String(site)));
const { registerHooks } = await import('node:module');
registerHooks({
  resolve: (id, context, next) => (id.startsWith('virtual:') ? { url: id, shortCircuit: true } : next(id, context)),
  load: (url, context, next) => (url.startsWith('virtual:') ? { format: 'module', shortCircuit: true, source: 'export const e = new Error();' } : next(url, context)),
});
for (const id of ['virtual:my module', 'virtual:\u2028x', "virtual:it's"]) console.log(JSON.stringify((await import(id)).e.stack.split('\n').slice(1, 2)));
`,
      [`${FOLDER}/c 50.cjs`]: "module.exports = () => new Error('c');",
    },
  },
} satisfies ParityCase;
