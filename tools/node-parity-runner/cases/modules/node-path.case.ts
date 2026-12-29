import type { ParityCase } from '../../src/types.ts';

/** `NODE_PATH` and Node's own global directories: for `require` alone, behind every `node_modules`, read once. */
const PRINT = `
const Module = require('node:module');
const { dirname } = require('node:path');
const tell = (name, find) => {
  try { console.log(name, find()); } catch (error) { console.log(name, error.code); }
};
const own = (paths) => paths && paths.map((dir) => dir.replace(dirname(dirname(process.execPath)), '<node>'));
console.log(own(Module.globalPaths));
console.log(own(Module._resolveLookupPaths('x', { paths: ['/p/node_modules'] })), own(Module._resolveLookupPaths('x', null)));
console.log(own(Module._resolveLookupPaths('x', { paths: [] })), Module._resolveLookupPaths('./x', null));
for (const name of ['file', 'dir', 'pkg', 'pkg/sub', 'exported', 'exported/hidden', 'both', 'home', 'libraries', '@scope/name', 'nowhere'])
  tell(name, () => require(name));
tell('resolve', () => require.resolve('dir').split('/').slice(-3).join('/'));
tell('resolve paths', () => require.resolve('dir', { paths: ['/nowhere'] }).split('/').slice(-3).join('/'));
tell('_resolveFilename', () => Module._resolveFilename('file', module).split('/').slice(-2).join('/'));
process.env.NODE_PATH = process.cwd() + '/late';
tell('late', () => require('late'));
Module.globalPaths.push(process.cwd() + '/late');
tell('pushed', () => require('late'));
process.chdir('sub');
tell('after chdir', () => require('relative'));
tell('home after chdir', () => require('home2'));
import('file').catch((error) => console.log('import', error.code));
`;

export default {
  kind: 'child-worker',
  cwd: '/project',
  expectedPhysicalWorkers: 5,
  setup: {
    files: {
      'project/main.cjs': PRINT,
      'project/extra/file.js': "module.exports = 'a file';",
      'project/extra/dir/index.js': "module.exports = 'a directory';",
      'project/extra/pkg/package.json': '{"main":"lib/main"}',
      'project/extra/pkg/lib/main.js': "module.exports = 'a package';",
      'project/extra/pkg/sub.js': "module.exports = 'its file';",
      'project/extra/exported/package.json': '{"exports":"./in.js"}',
      'project/extra/exported/in.js': "module.exports = 'its exports';",
      'project/extra/exported/hidden.js': '',
      'project/extra/both/index.js': "module.exports = 'NODE_PATH';",
      'project/extra/@scope/name/index.js': "module.exports = 'scoped';",
      'project/node_modules/both/index.js': "module.exports = 'node_modules';",
      'project/late/late.js': "module.exports = 'late';",
      'project/other/relative.js': "module.exports = 'from the first directory';",
      'project/sub/other/relative.js': "module.exports = 'from the present one';",
      'project/home/.node_modules/home.js': "module.exports = 'of the home';",
      'project/home/.node_modules/home2.js': "module.exports = 'of the home as it was';",
      'project/sub/home/.node_modules/home2.js': "module.exports = 'of another home';",
      'project/home/.node_libraries/libraries.js': "module.exports = 'libraries';",
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    (async () => {
      const cwd = process.cwd();
      for (const env of [{}, { NODE_PATH: '' }, { NODE_PATH: ':' + cwd + '/extra::./other', HOME: cwd + '/home' }, { HOME: 'home' }, { HOME: cwd + '/sub/../home/' }]) {
        const { NODE_PATH, HOME, ...rest } = process.env;
        const child = spawn('node', ['main.cjs'], { env: { ...rest, ...env } });
        let out = '';
        for (const name of ['stdout', 'stderr']) child[name].setEncoding('utf8').on('data', (part) => { out += part; });
        await new Promise((resolve) => child.on('close', resolve));
        console.log(out.replaceAll(cwd, '<project>'));
      }
    })();
  `,
} satisfies ParityCase;
