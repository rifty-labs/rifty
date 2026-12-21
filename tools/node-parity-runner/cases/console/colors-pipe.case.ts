import type { ParityCase } from '../../src/types.ts';

/**
 * The program's global console on pipes, Node v24.16.0 `colorMode: 'auto'`: no TTY, so only
 * `FORCE_COLOR` (read first, any stream) colours. Same env matrix as `colors-terminal`, stdout and
 * stderr compared.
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
  stdin: [],
  stderr: true,
  code: `
    const process = require('node:process');
    for (const base of ${JSON.stringify(BASES)}) {
      for (const extra of ${JSON.stringify(VARS)}) {
        const env = { ...base, ...extra };
        for (const key of Object.keys(process.env)) delete process.env[key];
        Object.assign(process.env, env);
        const tag = JSON.stringify(env);
        console.log('out', tag, 200, { a: true }, [null]);
        console.error('err', tag, 200, 'x');
        console.dir({ d: 1 });
      }
    }
  `,
};

export default c;
