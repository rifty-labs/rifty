import type { ParityCase } from '../../src/types.ts';

/** The first parse of a program that froze the prototype: its methods are not put there by the file. */
export default {
  patchesSharedRealm: true,
  code: `
    const url = require('node:url');
    Object.freeze(url.Url.prototype);
    console.log(url.parse('/a?b').path, url.format({ pathname: '/c' }), url.resolve('/one/two', 'three'));
  `,
} satisfies ParityCase;
