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
let text; try { text = make().stack; } catch (e) { text = 'threw ' + e.message; }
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
run('entry', () => map.findEntry(0, 0).originalSource + ' ' + inspect(map));
run('stack', () => top(require('./inline.js').run()) + ' ' + (calls > 1));
`,
  // A map URL Node's reader throws on fails the load of its own module only.
  'broken.cjs': `
require('./inline.js');
run('require', () => typeof require('./broken.js').run);
run('again', () => typeof require('./broken.js').run);
run('others', () => top(require('./inline.js').run()) + ' ' + Boolean(m.findSourceMap(require.resolve('./inline.js'))));
import('./broken.mjs').catch((e) => e).then((e) => run('import', () => [e.name, e.code].join(' ')));
`,
  'options.cjs': `
Object.prototype.nodeModules = true;
m.setSourceMapsSupport(true); delete Object.prototype.nodeModules;
run('support', () => JSON.stringify(m.getSourceMapsSupport()));
const file = require.resolve('./inline.js'); require(file);
const spellings = [file, 'inline.js', './x/../inline.js', file.replace('/inline', '//inline'), file.replace('/inline', '/x/../inline')];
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
      'broken.js': `${RUN}${LINK}data:application/json;base64`,
      'broken.mjs': `export const x = 1;\n${LINK}data:application/json;base64`,
    },
  },
} satisfies ParityCase;
