import type { ParityCase } from '../../src/types.ts';

/** `console.log(process.env)` prints a plain object, no `[Object: null prototype]`. */
const c: ParityCase = {
  code: `
    const { env } = require('node:process');
    const { inspect } = require('node:util');
    for (const key of Object.keys(env)) delete env[key];
    env.A = '1';
    env['B-C'] = 'x';
    console.log(env);
    console.log(inspect(env, { depth: -1 }), env.hasOwnProperty('A'), typeof env.toString);
  `,
};

export default c;
