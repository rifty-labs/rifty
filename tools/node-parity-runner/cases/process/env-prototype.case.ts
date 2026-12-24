import type { ParityCase } from '../../src/types.ts';

/** `process.env` inherits `Object.prototype`: `env.hasOwnProperty(…)`, as older packages call it. */
const c: ParityCase = {
  code: `
    const { env } = process;
    for (const key of Object.keys(env)) delete env[key];
    env.A = '1';
    console.log(env.hasOwnProperty('A'), env.hasOwnProperty('B'), 'toString' in env);
    console.log(typeof env.toString, env instanceof Object, String(env), Object.keys(env).join());
    console.log(JSON.stringify(env), { ...env });
  `,
};

export default c;
