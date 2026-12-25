/** `clearImmediate` takes a proxy of the handle: Vue's `reactive` hands one out for a handle kept in its state. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  code: `
    const handle = setImmediate(() => console.log('ran'));
    clearImmediate(new Proxy(handle, {}));
    console.log(handle.hasRef());
    setTimeout(() => console.log('end'), 15);
  `,
};

export default c;
