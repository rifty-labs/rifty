import type { ParityCase } from '../../src/types.ts';

/** A request without an extension tries the names registered in `require.extensions`, in order (ts-node, @babel/register). */
export default {
  code: String.raw`
const show = (n, f) => { let r; try { r = f(); } catch (e) { r = e.code; } console.log(n, JSON.stringify(r)); };
show('before', () => require('./kind'));
const js = require.extensions['.js'];
require.extensions['.ts'] = (m, file) => { m.exports = 'ts ' + file.slice(__dirname.length); };
show('file', () => require('./kind'));
show('js first', () => require('./both'));
show('index', () => require('./dir'));
show('main', () => require('pkg'));
show('main index', () => require('pkg2'));
show('bare file', () => require('pkg/deep'));
show('exports', () => require('strict/deep'));
show('imports', () => require('#kind'));
show('resolve', () => require.resolve('kind', { paths: [__dirname] }));
show('resolve rel', () => require.resolve('./kind', { paths: [__dirname] }).slice(__dirname.length));
require.extensions['.x.y'] = (m) => { m.exports = 'multi-dot'; };
show('multi-dot', () => require('./multi'));
delete require.extensions['.js'];
show('js gone, ts found', () => require.resolve('./both2').slice(__dirname.length));
require.extensions['.js'] = js;
show('js last', () => require.resolve('./both3').slice(__dirname.length));
delete require.extensions['.ts'];
show('ts gone', () => require('./other'));
`,
  setup: {
    files: {
      'package.json': '{"name":"app","imports":{"#kind":"./kind"}}',
      'kind.ts': '',
      'other.ts': '',
      'both.js': "module.exports = 'js';",
      'both.ts': '',
      'both2.js': '',
      'both2.ts': '',
      'both3.js': '',
      'both3.ts': '',
      'dir/index.ts': '',
      'multi.x.y': '',
      'node_modules/pkg/package.json': '{"main":"lib/main"}',
      'node_modules/pkg/lib/main.ts': '',
      'node_modules/pkg/deep.ts': '',
      'node_modules/pkg2/package.json': '{"main":"lib"}',
      'node_modules/pkg2/lib/index.ts': '',
      'node_modules/strict/package.json': '{"exports":{"./deep":"./deep"}}',
      'node_modules/strict/deep.ts': '',
    },
  },
} satisfies ParityCase;
