import type { ParityCase } from '../../src/types.ts';

/**
 * A file loaded again with another map, none, a broken one, or one beside it (ADR-0670): CommonJS after
 * `delete require.cache` (Node keeps the map of a build before while its module lives), an ES module at a
 * new URL (Node compiles a URL once). The oracle of rifty's `loader.invalidate()` path:
 * `packages/runtime-js/tests/source-maps/reload.fault.test.ts`.
 */
const HEAD = String.raw`
const m = require('node:module'); const fs = require('node:fs'); const path = require('node:path');
const LINK = '//# source' + 'MappingURL=';
const map = (s) => JSON.stringify({ version: 3, names: [], sources: [s], mappings: 'AACA' });
const inline = (s) => LINK + 'data:application/json;base64,' + Buffer.from(map(s)).toString('base64');
const top = (e) => e.stack.split('\n')[1]?.trim().replace(/\(.*\//, '(<R>/').replace(/\?v=\d+/, '');
const src = (f) => { try { return m.findSourceMap(f)?.payload?.sources?.map((s) => path.basename(s)).join() ?? 'none'; } catch (e) { return e.code; } };
const hooked = (make) => { const keep = Error.prepareStackTrace; Error.prepareStackTrace = (e, t) => path.basename(String(t[0].getFileName())) + ':' + t[0].getLineNumber();
  try { return make().stack; } finally { Error.prepareStackTrace = keep; } };
`;
const CJS = String.raw`
const RUN = 'exports.run = function run() { return new Error("x"); };\n';
let n = 0;
function row(label, before, after, opts = {}) {
  const file = path.resolve((opts.dir ?? '') + 'c' + n++ + '.js'); fs.mkdirSync(path.dirname(file), { recursive: true });
  for (const [name, text] of Object.entries(opts.files ?? {})) fs.writeFileSync(path.resolve(name), text);
  fs.writeFileSync(file, RUN + before);
  const first = require(file); const made = first.run();
  const firstTop = opts.readFirst ? top(first.run()) : '-';
  opts.between?.();
  delete require.cache[file]; fs.writeFileSync(file, RUN + after);
  for (const [name, text] of Object.entries(opts.after ?? {})) fs.writeFileSync(path.resolve(name), text);
  let second; try { second = require(file); } catch (e) { console.log('cjs', label, opts.readFirst ? 'read' : 'unread', '| require threw', e.name, e.code); return; }
  console.log('cjs', label, opts.readFirst ? 'read' : 'unread', '| first', firstTop, '| new', top(second.run()), '| find', src(file), '| old error', top(made), '| hook', hooked(second.run));
}
const ext = (s) => { const name = 'e' + n + '-' + s + '.js.map'; return [LINK + name, { [name]: map(s + '.ts') }]; };
m.setSourceMapsSupport(true);
for (const readFirst of [false, true]) {
  row('mapped>none', inline('a.ts'), '', { readFirst });
  row('mapped>other', inline('a.ts'), inline('b.ts'), { readFirst });
  row('mapped>no-data', inline('a.ts'), LINK + 'data:application/json;base64', { readFirst });
  row('mapped>bad-json', inline('a.ts'), LINK + 'data:application/json;base64,' + btoa('{'), { readFirst });
  row('mapped>missing-file', inline('a.ts'), LINK + 'nope.js.map', { readFirst });
  row('none>mapped', '', inline('b.ts'), { readFirst });
  { const [link, files] = ext('e'); row('inline>external', inline('a.ts'), link, { readFirst, after: files }); }
  { const [link, files] = ext('e'); row('external>inline', link, inline('b.ts'), { readFirst, files }); }
  { const [link, files] = ext('e'); const [, later] = ext('f'); row('external>same-name-rewritten', link, link, { readFirst, files, after: { [Object.keys(files)[0]]: Object.values(later)[0] } }); }
  row('mapped>none off-between', inline('a.ts'), '', { readFirst, between: () => m.setSourceMapsSupport(false) });
  m.setSourceMapsSupport(true);
  row('mapped>other off-between', inline('a.ts'), inline('b.ts'), { readFirst, between: () => m.setSourceMapsSupport(false) });
  m.setSourceMapsSupport(true);
  row('mapped>other off-on-between', inline('a.ts'), inline('b.ts'), { readFirst, between: () => { m.setSourceMapsSupport(false); m.setSourceMapsSupport(true); } });
  m.setSourceMapsSupport(false);
  row('mapped>other on-between', inline('a.ts'), inline('b.ts'), { readFirst, between: () => m.setSourceMapsSupport(true) });
  row('nm mapped>none', inline('a.ts'), '', { readFirst, dir: 'node_modules/p/' });
  m.setSourceMapsSupport(true, { nodeModules: true });
  row('nm(opt) mapped>none', inline('a.ts'), '', { readFirst, dir: 'node_modules/p/' });
  row('nm(opt) mapped>other', inline('a.ts'), inline('b.ts'), { readFirst, dir: 'node_modules/p/' });
  m.setSourceMapsSupport(true, { generatedCode: true });
  row('generated mapped>none', inline('a.ts'), '', { readFirst });
  m.setSourceMapsSupport(true);
}
`;
const ESM = String.raw`
const RUN = 'export function run() { return new Error("x"); }\n';
let n = 0;
async function row(label, before, after, opts = {}) {
  const file = path.resolve('m' + n++ + '.mjs'); const url = require('node:url').pathToFileURL(file).href;
  for (const [name, text] of Object.entries(opts.files ?? {})) fs.writeFileSync(path.resolve(name), text);
  fs.writeFileSync(file, RUN + before);
  const first = await import(url + '?v=1'); const made = first.run();
  const firstTop = opts.readFirst ? top(first.run()) : '-';
  opts.between?.();
  fs.writeFileSync(file, RUN + after);
  for (const [name, text] of Object.entries(opts.after ?? {})) fs.writeFileSync(path.resolve(name), text);
  let second; try { second = await import(url + '?v=2'); } catch (e) { console.log('esm', label, opts.readFirst ? 'read' : 'unread', '| import threw', e.name, e.code); return; }
  console.log('esm', label, opts.readFirst ? 'read' : 'unread', '| first', firstTop, '| new', top(second.run()), '| find v1', src(url + '?v=1'), '| find v2', src(url + '?v=2'), '| find bare', src(url), '| old error', top(made), '| hook', hooked(second.run));
}
const ext = (s) => { const name = 'e' + n + '-' + s + '.js.map'; return [LINK + name, { [name]: map(s + '.ts') }]; };
(async () => {
  m.setSourceMapsSupport(true);
  for (const readFirst of [false, true]) {
    await row('mapped>none', inline('a.ts'), '', { readFirst });
    await row('mapped>other', inline('a.ts'), inline('b.ts'), { readFirst });
    await row('mapped>no-data', inline('a.ts'), LINK + 'data:application/json;base64', { readFirst });
    await row('mapped>missing-file', inline('a.ts'), LINK + 'nope.js.map', { readFirst });
    await row('none>mapped', '', inline('b.ts'), { readFirst });
    { const [link, files] = ext('e'); await row('inline>external', inline('a.ts'), link, { readFirst, after: files }); }
    { const [link, files] = ext('e'); await row('external>inline', link, inline('b.ts'), { readFirst, files }); }
    await row('mapped>none off-on-between', inline('a.ts'), '', { readFirst, between: () => { m.setSourceMapsSupport(false); m.setSourceMapsSupport(true); } });
  }
})();
`;

export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 2,
  code: `
    const { spawn } = require('node:child_process');
    (async () => {
      for (const name of ['cjs.cjs', 'esm.cjs']) {
        console.log('$', name);
        const child = spawn('node', [name], { stdio: 'inherit' });
        console.log(await new Promise((resolve) => child.on('close', resolve)));
      }
    })();
  `,
  setup: { files: { 'cjs.cjs': HEAD + CJS, 'esm.cjs': HEAD + ESM } },
} satisfies ParityCase;
