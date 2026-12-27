import type { ParityCase } from '../../src/types.ts';

/** The function `promisify` gives calls the original on its own `this`. */
const c: ParityCase = {
  code: `
    const { promisify } = require('node:util');
    const box = { value: 7, read(add, done) { done(null, this?.value + add); } };
    box.later = promisify(box.read);
    (async () => {
      console.log(await box.later(1), await promisify(box.read).call({ value: 1 }, 2), box.later.name, box.later.length);
      console.log(await promisify(function (done) { 'use strict'; done(null, this === undefined); })());
    })();
  `,
};

export default c;
