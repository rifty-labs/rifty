import type { ParityCase } from '../../src/types.ts';
import { sourceMapFiles } from './source-map-files.ts';

/** `module.findSourceMap`, `SourceMap`, `getSourceMapsSupport`, `setSourceMapsSupport` and `process`'s two (ADR-0670). */
const PROGRAM = String.raw`
    const m = require('node:module');
    const { pathToFileURL } = require('node:url');
    const fs = require('node:fs');
    const path = require('node:path');
    const file = require.resolve('./mapped/tsc/service.js');
    const root = pathToFileURL(path.dirname(path.dirname(file))).href;
    const text = (value) => JSON.stringify(value, (_, v) => v === undefined ? '<undefined>' : v)?.replaceAll(root, '<R>');
    const run = (label, read) => {
      try { console.log(label, text(read())); } catch (e) { console.log(label, e.name, e.code, e.message); }
    };
    const names = ['findSourceMap', 'SourceMap', 'getSourceMapsSupport', 'setSourceMapsSupport'];
    for (const n of names) {
      const { value, ...rest } = Object.getOwnPropertyDescriptor(m, n);
      run(n, () => [value.name, value.length, rest]);
    }
    class Early extends m.SourceMap { twice() { return this.payload.sources.concat(this.payload.sources); } }
    run('process', () => [process.sourceMapsEnabled, process.setSourceMapsEnabled.length, process.setSourceMapsEnabled.name]);
    const support = () => { const s = m.getSourceMapsSupport(); return [s, Object.isFrozen(s), Object.getPrototypeOf(s)]; };
    run('support', support);
    run('off', () => { require(file); return m.findSourceMap(file); });
    process.setSourceMapsEnabled(true);
    run('on', () => [process.sourceMapsEnabled, support()]);
    run('loaded before', () => m.findSourceMap(file));
    delete require.cache[file];
    require(file);
    const map = m.findSourceMap(file);
    run('find', () => [map instanceof m.SourceMap, map.constructor === m.SourceMap, m.findSourceMap(pathToFileURL(file).href) === map]);
    run('payload', () => map.payload); run('lines', () => map.lineLengths);
    run('entry', () => [map.findEntry(12, 14), map.findEntry(0, 0), map.findEntry(999, 0)]);
    run('origin', () => [map.findOrigin(13, 15), map.findOrigin(0, 0)]);
    run('no file', () => [m.findSourceMap('/nope.js'), m.findSourceMap('nope'), m.findSourceMap(), m.findSourceMap('node:fs')]);
    const payload = JSON.parse(fs.readFileSync(file + '.map', 'utf8'));
    run('new', () => { const own = new m.SourceMap(payload, { lineLengths: [1, 2] }); return [own.payload.sources, own.lineLengths, own.findEntry(12, 14)]; });
    run('extended', () => { const own = new Early(payload); return [own instanceof m.SourceMap, own.twice(), own.lineLengths]; });
    run('sections', () => new m.SourceMap({ version: 3, sections: [{ offset: { line: 5, column: 2 }, map: payload }] }).findEntry(17, 14));
    run('members', () => Object.getOwnPropertyNames(m.SourceMap.prototype).sort());
    for (const bad of [undefined, null, 'x', []]) run('bad payload ' + String(bad), () => new m.SourceMap(bad));
    run('no new', () => m.SourceMap(payload));
    for (const bad of [1, undefined, 'true']) { run('bad enabled', () => process.setSourceMapsEnabled(bad)); run('bad enabled', () => m.setSourceMapsSupport(bad)); }
    run('bad options', () => m.setSourceMapsSupport(true, null)); run('bad options', () => m.setSourceMapsSupport(true, { nodeModules: 1 }));
    run('bad options', () => m.setSourceMapsSupport(true, { generatedCode: 'x' }));
    run('some', () => { m.setSourceMapsSupport(true, { generatedCode: true }); return support(); });
    run('off, kept', () => { process.setSourceMapsEnabled(false); return [process.sourceMapsEnabled, m.findSourceMap(file) === map]; });
    process.setSourceMapsEnabled(true);
    const write = (name, content) => { const to = path.join(path.dirname(file), name); fs.writeFileSync(to, content); return to; };
    const found = (label, source) => run(label, () => { const to = write('case-' + label.replace(/\W/g, '') + '.js', source); try { require(to); } catch {} return Boolean(m.findSourceMap(to)); });
    const link = '//# source' + 'MappingURL=';
    found('last comment', link + 'nope.map\n0;' + '\n' + link + 'service.js.map');
    found('comment, then code', link + 'service.js.map\n0;');
    found('in a string', 'const x = "\\\n' + link + 'service.js.map";');
    found('in a template', 'const x = ' + '\x60\n' + link + 'service.js.map\n\x60;');
    found('in a template, last line', 'const x = ' + '\x60\n' + link + 'service.js.map\x60;');
    found('in a block comment', '/*\n' + link + 'service.js.map\n*/');
    found('after code', '0; ' + link + 'service.js.map');
    found('old form', '//@ source' + 'MappingURL=service.js.map');
    found('quoted', link + '"service.js.map"');
    found('text after', link + 'service.js.map and more');
    found('string after the comment', link + 'service.js.map\nconst x = "' + link + 'nope";');
    found('template after the comment', link + 'service.js.map\nconst x = ' + '\x60\n' + link + 'nope\x60;');
    found('no such file', link + 'nope.map'); found('another scheme', link + 'https://example.com/x.map');
    write('broken.map', '{oops'); found('broken json', link + 'broken.map');
    found('data url', link + 'data:application/json;charset=utf-8;base64,' + Buffer.from(JSON.stringify(payload)).toString('base64'));
    found('data url, plain', link + 'data:application/json,' + encodeURIComponent(JSON.stringify(payload)));
    found('data url, another type', link + 'data:text/plain;base64,' + Buffer.from(JSON.stringify(payload)).toString('base64'));
    import('node:module').then((ns) => run('named', () => names.map((n) => ns[n] === m[n]))).finally(() => process.setSourceMapsEnabled(false));
`;

export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  code: "require('node:child_process').spawn('node', ['program.cjs'], { stdio: 'inherit' });",
  setup: { files: { ...sourceMapFiles, 'program.cjs': PROGRAM } },
} satisfies ParityCase;
