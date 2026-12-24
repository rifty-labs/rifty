import type { ParityCase } from '../../src/types.ts';

// `require.resolve.paths` and `require.resolve(request, { paths })`: ts-node finds the project's
// TypeScript with both, Nest its schematics binary. Node's list ends with the global folders
// (`$HOME/.node_modules` …), which rifty does not search: only the project's part is compared.
const c: ParityCase = {
  setup: {
    files: {
      'near.js': '',
      'lib/near.js': '',
      'lib/deep/.keep': '',
      'node_modules/both/index.js': '',
      'lib/node_modules/both/index.js': '',
      'lib/node_modules/only/index.js': '',
      'lib/node_modules/shut/package.json': '{"exports":{"./gone":"./gone.js"}}',
      'extra/node_modules/both/index.js': '',
      'extra/node_modules/shut/index.js': '',
    },
  },
  code: `
    const path = require('path');
    const { createRequire } = require('module');
    const Module = require('module');
    const at = (...p) => path.join(__dirname, ...p);
    const show = (v) => typeof v === 'string' && path.isAbsolute(v) ? path.relative(__dirname, v) : v;
    const run = (fn) => { try { return show(fn()); } catch (e) { return [e.name, e.code, String(e.message).split('\\n')[0].split(__dirname).join('.')]; } };
    const resolve = (request, paths, from = require) => run(() => from.resolve(request, { paths }));
    const own = (list) => list && list.filter((p) => p.startsWith(__dirname)).map(show);
    const row = (label, value) => console.log(label, JSON.stringify(value));

    row('bare', [resolve('both'), resolve('both', [at('lib')]), resolve('both', [at('lib/deep'), at('extra')]), resolve('both', [at('extra'), at('lib')])]);
    row('later path', [resolve('only', [at('extra'), at('lib')]), resolve('only', [at('extra')]), resolve('only', [at('missing')])]);
    row('inside node_modules', resolve('only', [at('lib/node_modules/both')]));
    row('relative', [resolve('./near'), resolve('./near', [at('lib')]), resolve('./near', [at('missing'), at('lib')]), resolve('./near', [at('missing')]), resolve('../near', [at('lib')])]);
    row('cwd-relative path', [resolve('both', [path.relative('.', at('lib'))]), resolve('./near', [path.relative('.', at('lib'))])]);
    row('empty', [resolve('both', []), resolve('./near', []), resolve('fs', []), resolve('node:fs', [])]);
    row('absolute', resolve(at('near'), [at('lib')]));
    row('not exported', [resolve('shut', [at('lib'), at('extra')])[1], resolve('shut/gone', [at('lib'), at('extra')])[1]]);
    row('options', [run(() => require.resolve('both', {})), run(() => require.resolve('both', null)), run(() => require.resolve('both', undefined))]);
    row('invalid', [resolve('both', 'lib'), resolve('both', null), resolve('both', [1]), run(() => require.resolve(1)), run(() => require.resolve.paths(1))]);
    row('paths', [own(require.resolve.paths('both')), own(require.resolve.paths('./near')), own(require.resolve.paths('..')), require.resolve.paths('fs'), require.resolve.paths('node:fs'), own(require.resolve.paths('/abs')), own(require.resolve.paths('.hidden'))]);
    row('shape', [require.resolve.length, require.resolve.name, require.resolve.paths.length, require.resolve.paths.name, Object.keys(require.resolve)]);
    const inner = createRequire(at('lib/x.js'));
    row('createRequire', [own(inner.resolve.paths('both')), resolve('both', undefined, inner), resolve('both', [at('extra')], inner)]);
    row('_resolveFilename', [run(() => Module._resolveFilename('both', module, false, { paths: [at('lib')] })), run(() => Module._resolveFilename('only', module, false, { paths: [at('extra')] }))]);
    // Nest's CLI and ts-node.
    row('own paths', [resolve('both', inner.resolve.paths('both')), resolve('only', require.resolve.paths('only') || [])]);
  `,
};

export default c;
