import type { ParityCase } from '../../src/types.ts';

/** Maps beside what a program does to its realm, its modules and `SourceMap` itself (ADR-0670). */
const MAP = JSON.stringify({ version: 3, names: [], sources: ['src.ts'], mappings: 'AACA' });
const LINK = '//# source' + 'MappingURL=';
const INLINE = `${LINK}data:application/json;base64,${btoa(MAP)}`;
const RUN = 'exports.run = function run() { return new Error("x"); };\n';

const HEAD = String.raw`
const m = require('node:module');
const { inspect } = require('node:util');
const top = (error) => error.stack.split('\n')[1]?.replace(/\(.*\//, '(<R>/');
const run = (label, read) => {
  let text; try { text = read(); } catch (e) { text = [e.name, e.code].join(' '); }
  console.log(label, text);
};
`;
const PROGRAMS = {
  // Everything the reader takes from the realm, replaced before the first stack.
  'globals.cjs': `
const { run: make } = require('./inline.js'); const url = require('node:url');
const names = ['Map', 'WeakMap', 'WeakRef', 'Symbol', 'Object', 'Reflect', 'JSON', 'RegExp', 'TextDecoder'];
const kept = names.map((name) => globalThis[name]); const { pathToFileURL, fileURLToPath } = url;
const failing = (name) => () => { throw new Error('patched ' + name); };
names.forEach((name) => { globalThis[name] = failing(name); });
url.pathToFileURL = failing('pathToFileURL'); url.fileURLToPath = failing('fileURLToPath');
let text; const { from } = Buffer; const { toString } = Buffer.prototype; Buffer.from = failing('Buffer.from'); Buffer.prototype.toString = failing('toString');
try { text = make().stack; } catch (e) { text = 'threw ' + e.message; }
Buffer.from = from; Buffer.prototype.toString = toString;
names.forEach((name, i) => { globalThis[name] = kept[i]; }); Object.assign(url, { pathToFileURL, fileURLToPath });
console.log(top({ stack: text }) ?? text);
`,
  // The class is Node's before any map is read.
  'class.cjs': `
const { SourceMap } = m; const { prototype } = SourceMap;
run('names', () => Object.getOwnPropertyNames(prototype).join());
run('kinds', () => ['payload', 'lineLengths', 'findEntry'].map((n) => typeof Object.getOwnPropertyDescriptor(prototype, n).get + typeof Object.getOwnPropertyDescriptor(prototype, n).value).join());
run('shown', () => inspect(SourceMap) + ' ' + SourceMap.name + SourceMap.length);
run('not a map', () => prototype.payload);
const { findEntry } = prototype; let calls = 0;
prototype.findEntry = function (...args) { calls++; return Reflect.apply(findEntry, this, args); };
const map = new SourceMap(${MAP}); Object.freeze(prototype);
class Heir extends SourceMap { findEntry() { return {}; } }
run('heir', () => JSON.stringify([new Heir(${MAP}).findOrigin(1, 1), map.findOrigin(1, 1)]));
run('any receiver', () => JSON.stringify(prototype.findOrigin.call({ findEntry: () => ({}) }, 1, 1)));
Object.prototype.lineLengths = [1]; run('inherited', () => new SourceMap(${MAP}).lineLengths); delete Object.prototype.lineLengths;
run('entry', () => map.findEntry(0, 0).originalSource + ' ' + inspect(map));
run('stack', () => top(require('./inline.js').run()) + ' ' + (calls > 1));
`,
  // A map URL Node's reader throws on fails the load of its own module only.
  'broken.cjs': `
require('./inline.js');
run('require', () => typeof require('./broken.js').run);
run('again', () => typeof require('./broken.js').run);
for (const name of ['upper', 'hash', 'query']) run(name, () => typeof require('./broken-' + name + '.js'));
run('others', () => top(require('./inline.js').run()) + ' ' + Boolean(m.findSourceMap(require.resolve('./inline.js'))));
import('./broken.mjs').catch((e) => e).then((e) => run('import', () => [e.name, e.code].join(' ')));
`,
  // A dependency's hook finds its parent compiled, and turns maps off for what comes after.
  'order.cjs': `
const path = require('node:path'); const parent = path.resolve('parent.mjs');
m.registerHooks({ resolve(id, context, next) {
  if (id === './dep.mjs') { run('during', () => Boolean(m.findSourceMap(parent))); process.setSourceMapsEnabled(false); }
  return next(id, context);
} });
import('./parent.mjs').then(({ run: make }) => { process.setSourceMapsEnabled(true); run('after', () => Boolean(m.findSourceMap(parent)) + top(make())); });
`,
  // One name, two texts: the second one names no map, its text only quotes a comment.
  'reload.cjs': `
const fs = require('node:fs'); const file = require.resolve('./inline.js');
const first = require(file); delete require.cache[file]; const text = fs.readFileSync(file);
fs.writeFileSync(file, ${JSON.stringify(`${RUN}const s = "${LINK}";`)});
run('both', () => top(first.run()) + top(require(file).run()));
fs.writeFileSync(file, text); delete require.cache[file]; const third = require(file); delete require.cache[file];
fs.writeFileSync(file, ${JSON.stringify(`${LINK}data:application/json;base64`)});
run('failed', () => require(file)); run('stays', () => top(third.run()) + Boolean(m.findSourceMap(file)));
fs.writeFileSync(file, text);
`,
  // A stack through the file a \`sourceURL\` names.
  'alias.cjs': `
const path = require('node:path'); const target = path.resolve('plain.js'); const own = new m('virtual');
own._compile('//# source' + 'URL=file://' + target + '\\n' + ${JSON.stringify(RUN + INLINE)}, path.resolve('virtual.js'));
own._compile(${JSON.stringify(RUN + INLINE)}, path.resolve('virtual.js'));
run('alias', () => top(require('./plain.js').run()).replace(target, 'plain.js') + Boolean(m.findSourceMap(target)));
`,
  'hook.cjs': `
const { run: make } = require('./inline.js'); const format = Error.prepareStackTrace;
Error.prepareStackTrace = (error) => format(error, [{ getFileName() { throw new Error('read'); }, toString: () => 'own frame' }]);
run('own frame', () => top(make()));
`,
  'options.cjs': `
Object.prototype.nodeModules = true;
m.setSourceMapsSupport(true); delete Object.prototype.nodeModules;
run('support', () => JSON.stringify(m.getSourceMapsSupport()));
const fs = require('node:fs'); const path = require('node:path'); const file = require.resolve('./inline.js'); require(file);
const spellings = [file, 'inline.js', './x/../inline.js', file.replace('/inline', '//inline'), file.replace('/inline', '/x/../inline')];
const upper = path.join(path.dirname(file), 'Node_Modules/x.js'); fs.mkdirSync(path.dirname(upper));
fs.copyFileSync(file, upper); run('case', () => top(require(upper).run()));
run('found by', () => spellings.map((name) => Boolean(m.findSourceMap(name))).join());
`,
  'comments.cjs': `
const fs = require('node:fs'); const path = require('node:path');
const link = '//# source' + 'MappingURL='; const inline = ${JSON.stringify(INLINE)};
const own = '\\n//# source' + 'URL=file:///named.js';
[inline.replace('# ', '#  '), inline.replace('# ', '#\\t'), inline.replace('//#', '<!--#'), inline.replace('URL=', 'URL=  '),
  inline + '\\n' + link, inline + '\\n' + link + ' ', inline + own, own.trim() + '\\n' + inline].forEach((text, i) => {
  const file = path.join(__dirname, 'case-' + i + '.js');
  fs.writeFileSync(file, 'exports.run = () => new Error("x");\\n' + text);
  const make = require(file).run;
  run(i, () => [Boolean(m.findSourceMap(file)), Boolean(m.findSourceMap('file:///named.js')), i < 6 ? top(make()) : ''].join(' '));
  delete require.cache[file];
});
fs.writeFileSync("it's.js", 'exports.run = () => new Error("x");\\n' + link + "it's.js.map"); fs.writeFileSync("it's.js.map", ${JSON.stringify(MAP)});
run('quoted', () => top(require("./it's.js").run()));
`,
};

export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: Object.keys(PROGRAMS).length,
  code: `
    const { spawn } = require('node:child_process');
    (async () => {
      for (const name of ${JSON.stringify(Object.keys(PROGRAMS))}) {
        console.log('$', name);
        const child = spawn('node', ['--enable-source-maps', name], { stdio: 'inherit' });
        console.log(await new Promise((resolve) => child.on('close', resolve)));
      }
    })();
  `,
  setup: {
    files: {
      ...Object.fromEntries(Object.entries(PROGRAMS).map(([name, text]) => [name, HEAD + text])),
      'inline.js': RUN + INLINE,
      'plain.js': RUN,
      'parent.mjs': `import './dep.mjs';\n${RUN.replace('exports.run =', 'export const run =')}${INLINE}`,
      'dep.mjs': 'export {};',
      'broken-upper.js': `${LINK}DATA:application/json;base64`,
      'broken-hash.js': `${LINK}data:application/json;base64#a,b`,
      'broken-query.js': `${LINK}data:application/json;base64?a`,
      'broken.js': `${RUN}${LINK}data:application/json;base64`,
      'broken.mjs': `export const x = 1;\n${LINK}data:application/json;base64`,
    },
  },
} satisfies ParityCase;
