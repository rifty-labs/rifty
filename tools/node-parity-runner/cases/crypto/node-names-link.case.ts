import type { ParityCase } from '../../src/types.ts';

/**
 * ADR-0622: `node:crypto` has Node's names, each of Node's kind, and pnpm 11.25+'s static import
 * (`createPrivateKey, createPublicKey, KeyObject, sign, verify`, pnpr) links; `getFips()` is 0
 * without a FIPS provider. What a loud name does when used is a rifty ceiling
 * (`runtime-js/src/builtins/crypto-node-names.test.ts`), not parity.
 */
const c: ParityCase = {
  kind: 'esm',
  code: `
    import crypto, { createHash, createPrivateKey, createPublicKey, KeyObject, sign, verify } from 'node:crypto';
    import * as ns from 'node:crypto';
    console.log([createHash, createPrivateKey, createPublicKey, KeyObject, sign, verify].map((f) => typeof f).join(' '));
    console.log(({}) instanceof KeyObject, KeyObject === crypto.KeyObject, ns.sign === crypto.sign);
    console.log(Object.keys(crypto).sort().map((k) => k + ':' + typeof crypto[k]).join(' '));
    console.log(crypto.getFips());
  `,
};

export default c;
