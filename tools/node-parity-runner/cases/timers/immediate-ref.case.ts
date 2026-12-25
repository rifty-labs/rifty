/** `Immediate#ref`/`unref`/`hasRef` and its disposer; Next.js 16 calls them while it prerenders. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  code: `
    const proto = Object.getPrototypeOf(setImmediate(() => {}));
    console.log(Object.getOwnPropertyNames(proto).join());
    console.log(Object.getOwnPropertyDescriptor(proto, Symbol.dispose)?.enumerable);

    const held = setImmediate(function () {
      console.log('ran', this === held, held.hasRef(), held.ref().hasRef(), held.unref().hasRef());
    });
    console.log(held.hasRef(), held.unref() === held, held.hasRef(), held.unref().hasRef());
    console.log(held.ref() === held, held.hasRef(), held.ref().hasRef());

    const cleared = setImmediate(() => console.log('cleared ran'));
    clearImmediate(cleared);
    console.log(cleared.hasRef(), cleared.ref().hasRef());
    const disposed = setImmediate(() => console.log('disposed ran'));
    disposed[Symbol.dispose]();
    console.log(disposed.hasRef(), disposed.ref().hasRef());

    const plain = {};
    held.unref.call(plain);
    held.ref.call(plain);

    // An unref'd one still has its turn, in its place, while something else holds the process.
    setImmediate(() => console.log('first'));
    setImmediate(() => console.log('unref')).unref();
    setImmediate(() => console.log('last'));
    setTimeout(() => console.log('timer', held.hasRef()), 30);
  `,
};

export default c;
