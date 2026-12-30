import type { ParityCase } from '../../src/types.ts';

/** The `stack` of an `import()` that does not link: who awaits it, as V8's `at async …` frames. */
const files: Record<string, string> = {
  'own.mjs': 'export const a = 1;\n',
  'inner.cjs': "module.exports = async function inner() { await import('./bad5.mjs'); };\n",
  'main.mjs': `import { createRequire } from 'node:module';
const caught = async (run) => {
  try { await run(); } catch (e) { console.log(e.stack); }
};
async function named() { await import('./bad1.mjs'); }
const arrow = async () => { return await import('./bad2.mjs'); };
const plain = (file) => import(file);
await caught(named);
await caught(arrow);
await caught(() => plain('./bad3.mjs'));
await caught(async () => { for (const file of ['./own.mjs', './bad4.mjs']) await plain(file); });
await caught(createRequire(import.meta.url)('./inner.cjs'));
await import('./bad6.mjs').catch((e) => console.log(e.stack));
import('./bad7.mjs').then(null, (e) => console.log(e.stack));
await new Promise((done) => setTimeout(done, 20));
let asked = 0;
const prepare = Error.prepareStackTrace;
Error.prepareStackTrace = (e, sites) => {
  asked += 1;
  const program = sites.filter((site) => /main\\.mjs$/.test(site.getFileName() ?? ''));
  const shown = program.map((site) => [site.isAsync(), site.getFunctionName(), site.getLineNumber()]);
  return 'own ' + e.message + JSON.stringify(shown);
};
async function hooked() { await import('./bad8.mjs'); }
try { await hooked(); } catch (e) { console.log(e.stack, asked); }
Error.prepareStackTrace = prepare;
const both = await Promise.allSettled([import('./bad9.mjs'), import('./bad9.mjs')]);
for (const { reason } of both) console.log(reason.stack.split('\\n').slice(0, 4));
await named2();
async function named2() {
  await import('./bad10.mjs');
}
`,
};
for (let i = 1; i <= 10; i += 1) files[`bad${i}.mjs`] = "import { zz } from './own.mjs';\n";

export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  setup: { files },
  code: `
const child = require('node:child_process').spawn('node', ['main.mjs']);
let told = '';
for (const of of ['stdout', 'stderr']) child[of].on('data', (data) => { told += data; });
child.on('close', (code) => {
  // Frames of the loader itself are each one's own.
  const own = /^    at (?!.*(?:main\\.mjs|inner\\.cjs))/;
  const lines = told.split('\\n').filter((line) => !own.test(line));
  console.log(code, lines.join('\\n').replace(/(?:file:\\/\\/)?\\/(?:[^\\s()]*\\/)?(?=\\w+\\.[cm]js)/g, '<here>/'));
});
`,
} satisfies ParityCase;
