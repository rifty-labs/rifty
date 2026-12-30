import type { ParityCase } from '../../src/types.ts';

/** A value on the prototype of `process.env` is read, and is no variable of the process: rifty names Prisma's engines so. */
const c: ParityCase = {
  patchesSharedRealm: true,
  code: `
    const { env } = process;
    const own = Object.getPrototypeOf(env);
    Object.setPrototypeOf(env, { __proto__: own, FROM_PROTOTYPE: 'below' });
    const seen = () => [env.FROM_PROTOTYPE, 'FROM_PROTOTYPE' in env, Object.hasOwn(env, 'FROM_PROTOTYPE'), Object.keys(env).includes('FROM_PROTOTYPE'), 'FROM_PROTOTYPE' in { ...env }].join();
    console.log(seen());
    env.FROM_PROTOTYPE = 'own';
    console.log(seen());
    delete env.FROM_PROTOTYPE;
    console.log(seen());
    Object.setPrototypeOf(env, own);
    console.log(seen(), Object.getPrototypeOf(env) === own);
  `,
};
export default c;
