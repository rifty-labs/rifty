import type { ParityCase } from '../../src/types.ts';

export default {
  patchesSharedRealm: true,
  setup: {
    files: {
      'pkgs/node_modules/shared/index.js': '',
      'pkgs/last/node_modules/shared/index.js': '',
      'pkgs/last/node_modules/only/index.js': '',
    },
  },
  code: `
    const { registerHooks } = require('node:module');
    const root = __dirname + '/pkgs/';
    const paths = Array.from({ length: 256 }, (_, i) => root + i + '/src');
    paths.push(paths[0], root + 'last');
    let reads = 0;
    const options = { get paths() { reads++; return paths; } };
    const resolve = name => require.resolve(name, options).slice(__dirname.length);
    console.log(resolve('shared'), reads);
    try {
      require.resolve('shared', { paths: [...paths, null] });
    } catch (e) {
      console.log(e.code);
    }
    reads = 0;
    const hooks = registerHooks({
      resolve(name, context, next) {
        console.log('hook', name, reads);
        return next(name, context);
      }
    });
    try {
      console.log(resolve('only'));
      console.log('hook reads', reads);
    } finally {
      hooks.deregister();
    }

    // Guest collection methods must not observe the search directories.
    const { includes } = Array.prototype;
    const { add, has } = Set.prototype;
    let calls = 0;
    function guard(method) {
      return function (value, ...args) {
        if (typeof value === 'string' && value.endsWith('/node_modules')) calls++;
        return method.call(this, value, ...args);
      };
    }
    reads = 0;
    let result;
    try {
      Array.prototype.includes = guard(includes);
      Set.prototype.add = guard(add);
      Set.prototype.has = guard(has);
      result = resolve('shared');
    } finally {
      Array.prototype.includes = includes;
      Set.prototype.add = add;
      Set.prototype.has = has;
    }
    console.log(result, reads, calls);
  `,
  // docs/backlog/runtime-js/register-hooks-resolve-paths.md
  nodeDeclared: (stdout) => {
    if (!stdout.includes('hook reads 1\n')) throw new Error(`Node hook reads changed: ${stdout}`);
    return stdout.replace('hook reads 1\n', 'hook reads 518\n');
  },
} satisfies ParityCase;
