import type { ParityCase } from '../../src/types.ts';

// Node's own `parse_args.js` over rifty's primordials: values, tokens, and every refusal's text.
const c: ParityCase = {
  code: `
    const util = require('node:util');
    const { parseArgs } = util;
    const d = Object.getOwnPropertyDescriptor(util, 'parseArgs');
    console.log(parseArgs.name, parseArgs.length, d.enumerable, d.writable, d.configurable);
    console.log(Reflect.ownKeys(parseArgs), Object.getPrototypeOf(parseArgs) === Function.prototype, { parseArgs });

    const show = (label, config) => {
      try {
        const result = parseArgs(config);
        console.log(label, Object.getPrototypeOf(result.values) === null, JSON.stringify(result));
      } catch (error) {
        console.log(label, error.name, error.code, error instanceof TypeError, error.message);
      }
    };
    const options = {
      verbose: { type: 'boolean', short: 'v', multiple: true },
      port: { type: 'string', short: 'p', default: '3000' },
      host: { type: 'string', short: 'h' },
      color: { type: 'boolean', default: true },
      tag: { type: 'string', multiple: true, default: ['a', 'b'] },
    };
    const run = (label, args, more = {}) => show(label, { args, options, ...more });
    run('defaults', []);
    run('long', ['--port', '80', '--host=::1', '--verbose']);
    run('short group', ['-vvp8080', '-v']);
    run('group then value', ['-vh', 'local']);
    run('multiple', ['--tag', 'x', '--tag=y']);
    run('positionals', ['a', '--', '--port', 'b'], { allowPositionals: true });
    run('tokens', ['-vvh=x', 'pos', '--port=', '--', '-z'], { allowPositionals: true, tokens: true });
    run('negative', ['--no-color', '--no-verbose'], { allowNegative: true, tokens: true });
    run('proto', ['--__proto__=1', '--x'], { strict: false });
    run('loose', ['--nope', '--port', '-q', 'pos', '--verbose=1'], { strict: false });
    show('no options', { args: ['--a', 'b', '-c'], strict: false });
    show('empty string arg', { args: [''], allowPositionals: true });

    run('unknown', ['--nope']);
    run('unknown with positionals', ['--nope'], { allowPositionals: true });
    run('unknown short', ['-q']);
    run('unexpected positional', ['pos']);
    run('missing value', ['--host']);
    run('missing short value', ['-h']);
    run('ambiguous', ['--host', '--port']);
    run('ambiguous short', ['-h', '-v']);
    run('boolean with value', ['--color=1']);
    run('negated without allowNegative', ['--no-color']);
    run('negated string', ['--no-port'], { allowNegative: true });

    show('args type', { args: 'x' });
    show('strict type', { args: [], strict: 1 });
    show('tokens type', { args: [], tokens: 'yes' });
    show('options type', { args: [], options: null });
    show('option type', { args: [], options: { a: 1 } });
    show('type missing', { args: [], options: { a: {} } });
    show('type unknown', { args: [], options: { a: { type: 'number' } } });
    show('short type', { args: [], options: { a: { type: 'string', short: 1 } } });
    show('short long', { args: [], options: { a: { type: 'string', short: 'ab' } } });
    show('multiple type', { args: [], options: { a: { type: 'string', multiple: 1 } } });
    show('default type', { args: [], options: { a: { type: 'string', default: 1 } } });
    show('default not list', { args: [], options: { a: { type: 'string', multiple: true, default: 'x' } } });
    show('default list item', { args: [], options: { a: { type: 'boolean', multiple: true, default: [true, 'x'] } } });

    require('node:process').argv = ['node', 'script.js', '--color', '--port', '1'];
    show('process.argv', { options });
    show('no config', undefined);
    try {
      new parseArgs();
    } catch (error) {
      console.log(error.name, error.message);
    }
  `,
};

export default c;
