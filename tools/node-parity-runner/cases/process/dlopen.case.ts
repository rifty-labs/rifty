import type { ParityCase } from '../../src/types.ts';

/** What `process.dlopen` tells of its arguments and of a file that is not there; a file that is: rifty's refusal. */
const c: ParityCase = {
  code: `
    const { dlopen } = process;
    console.log(dlopen.name, dlopen.length);
    const said = (...args) => { try { process.dlopen(...args); } catch (e) { console.log(e.name, e.code, e.message); } };
    said();
    said({ exports: {} });
    said({ exports: {} }, '/nope.node');
    said({ exports: {} }, '/nope.node', 1);
  `,
};
export default c;
