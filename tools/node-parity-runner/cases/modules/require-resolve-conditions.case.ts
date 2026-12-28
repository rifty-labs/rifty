import type { ParityCase } from '../../src/types.ts';

const TARGETS = {
  'module-sync': './s.js',
  own: './own.js',
  import: './i.js',
  require: './r.js',
  default: './d.js',
};
const files: Record<string, string> = {
  'node_modules/a/package.json': JSON.stringify({
    name: 'a',
    exports: TARGETS,
    imports: { '#x': { own: './own.js', default: './d.js' } },
  }),
  'node_modules/only/package.json': JSON.stringify({ name: 'only', exports: { own: './own.js' } }),
  'node_modules/only/own.js': '1',
};
for (const target of Object.values(TARGETS)) files[`node_modules/a/${target.slice(2)}`] = '1';

/** `options.conditions` of `require.resolve` and `Module._resolveFilename`: Vitest's vm pools resolve by it. */
export default {
  code: String.raw`
const M = require('module'); const R = __dirname; const S = (...names) => new Set(names);
const show = (name, find) => { try { console.log(name, find().replace(R, '')) } catch (e) { console.log(name, e.name, e.code, e.message.replaceAll(R, '')) } };
const q = require.resolve; const inside = M.createRequire(R + '/node_modules/a/z.js').resolve;
show('own', () => q('a', { conditions: S('own') }));
show('none after it', () => q('a'));
show('undefined', () => q('a', { conditions: undefined }));
show('require', () => q('a', { conditions: S('node', 'require') }));
show('empty', () => q('a', { conditions: S() }));
show('array', () => q('a', { conditions: ['own'] }));
show('string', () => q('a', { conditions: 'own' }));
show('array, a file', () => q('./node_modules/a/i.js', { conditions: ['own'] }));
show('has', () => q('a', { conditions: { has: (name) => name === 'import' } }));
show('throws', () => q('a', { conditions: { has() { throw new Error('mine') } } }));
show('after a throw', () => q('a'));
show('paths', () => q('a', { paths: [R], conditions: S('import') }));
show('no target', () => q('only', { conditions: S('require') }));
show('a target', () => q('only', { conditions: S('own') }));
show('imports', () => inside('#x', { conditions: S('own') }));
show('self', () => inside('a', { conditions: S('own') }));
show('builtin', () => q('fs', { conditions: S('own') }));
show('_resolveFilename', () => M._resolveFilename('a', module, false, { conditions: S('import') }));
show('_resolveFilename, paths', () => M._resolveFilename('a', module, false, { paths: [R], conditions: S('import') }));
const hooks = M.registerHooks({ resolve: (name, context, next) => { console.log(name, context.conditions.join()); return next(name, context) } });
show('under hooks', () => q('a', { conditions: S('own') }));
hooks.deregister();
`,
  setup: { files },
} satisfies ParityCase;
