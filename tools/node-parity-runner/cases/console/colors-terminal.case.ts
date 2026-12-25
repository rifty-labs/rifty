import type { ParityCase } from '../../src/types.ts';

/**
 * The program's global console on a TTY (Node under an OS PTY, rifty behind its terminal), Node
 * v24.16.0 `colorMode: 'auto'`: each stream decides through `shouldColorize(stream)`, the live env
 * read per call. {TERM=xterm-256color, no TERM} × {none, FORCE_COLOR=1, FORCE_COLOR=0, NO_COLOR=1,
 * NODE_DISABLE_COLORS=1} on stdout and stderr (one transcript), then each method that formats
 * (printf, dir with its own options, table, assert, group) on a colour terminal.
 */
const BASES = [{ TERM: 'xterm-256color' }, {}];
const VARS = [
  {},
  { FORCE_COLOR: '1' },
  { FORCE_COLOR: '0' },
  { NO_COLOR: '1' },
  { NODE_DISABLE_COLORS: '1' },
];

const c: ParityCase = {
  kind: 'tty-keys',
  ttyKeys: [],
  code: `
    const process = require('node:process');
    const setEnv = (env) => {
      for (const key of Object.keys(process.env)) delete process.env[key];
      Object.assign(process.env, env);
    };
    for (const base of ${JSON.stringify(BASES)}) {
      for (const extra of ${JSON.stringify(VARS)}) {
        const env = { ...base, ...extra };
        setEnv(env);
        const tag = JSON.stringify(env);
        console.log('out', tag, 200, { a: true, s: 'x' }, [null, undefined]);
        console.info('info', 1n);
        console.debug('debug', Symbol('s'));
        console.error('err', tag, 200, 'x');
        console.warn('warn', false);
        console.log(tag);
      }
    }
    setEnv({ TERM: 'xterm-256color' });
    console.log('%s %d %i %j %O %%', 'a', 2, 3, { j: 1 }, { o: 5 }, [6]);
    console.log('%o %o', { a: { b: [1] } }, function f() {}, Array.from({ length: 30 }, (_, i) => i));
    console.log({ a: { b: { c: { d: 1 } } }, m: new Map([['k', 'v'.repeat(40)]]), s: 'w'.repeat(40) });
    console.log();
    console.dir({ a: { b: [1] }, n: 1 });
    console.dir({ a: { b: 1 }, n: 1 }, { depth: 0 });
    console.dir({ n: 1 }, { colors: false });
    console.dir('s');
    console.table([{ a: 1, b: 'x' }, { a: null, c: true }]);
    console.table([1, 'two']);
    console.table(5);
    console.assert(false, { a: 1 });
    console.assert(false, 'assert %s', 'x', 2);
    console.assert(false);
    console.group({ g: 1 }, 2);
    console.log({ inner: [1] });
    console.groupEnd();
    console.log('end');
  `,
};

export default c;
