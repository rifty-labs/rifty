import type { ParityCase } from '../../src/types.ts';

/**
 * ADR-0623: `node:crypto` has Node's names, each of Node's kind, and pnpm 11.25+'s static import
 * (`createPrivateKey, createPublicKey, KeyObject, sign, verify`, pnpr) links; `getFips()` is 0
 * without a FIPS provider. What a loud name does when used is a rifty ceiling
 * (`runtime-js/src/builtins/crypto-node-names.test.ts`), not parity.
 */
/** Absent in rifty: detected by presence, JS fallback runs (ADR-0623 §4, `crypto/node-forge-fallback`;
 * owner backlog `runtime-js/crypto-sync-subset-expansion`). */
const DETECTED =
  'generateKeyPair generateKeyPairSync pbkdf2 pbkdf2Sync privateDecrypt privateEncrypt publicDecrypt publicEncrypt';

const c: ParityCase = {
  kind: 'esm',
  nodeDeclared(stdout) {
    let out = stdout;
    for (const name of DETECTED.split(' ')) {
      if (!out.includes(` ${name}:function `)) throw new Error(`Node lacks ${name}`);
      out = out.replace(` ${name}:function `, ' ');
    }
    return out;
  },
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
