import type { ParityCase } from '../../src/types.ts';

/**
 * ADR-0623: a named import of any name Node exports from a builtin links and reads what the default
 * export's property reads — `undefined` for one rifty lacks, so identity holds on both sides. pnpm
 * 11.25+'s static `node:crypto` import (pnpr), `node:process`' `getBuiltinModule`; `getFips()` is 0
 * without a FIPS provider; `getCurves` has Node's shape (an arrow: no name, not constructible).
 */
const c: ParityCase = {
  kind: 'esm',
  code: `
    import crypto, { createHash, createPrivateKey, createPublicKey, KeyObject, sign, verify, getFips, getCurves } from 'node:crypto';
    import * as ns from 'node:crypto';
    import process, { getBuiltinModule } from 'node:process';
    import * as pns from 'node:process';
    console.log(typeof createHash, createHash === crypto.createHash);
    console.log([createPrivateKey, createPublicKey, KeyObject, sign, verify].map((f, i) =>
      f === crypto[['createPrivateKey', 'createPublicKey', 'KeyObject', 'sign', 'verify'][i]]).join(' '));
    console.log(ns.KeyObject === crypto.KeyObject, 'createPrivateKey' in ns, 'pbkdf2Sync' in ns);
    console.log(getBuiltinModule === process.getBuiltinModule, pns.getBuiltinModule === process.getBuiltinModule);
    console.log(getFips(), Array.isArray(getCurves()));
    let made = 'constructs';
    try { new getCurves(); } catch (e) { made = e.constructor.name; }
    console.log(JSON.stringify(getCurves.name), Object.hasOwn(getCurves, 'prototype'), made, getCurves() !== getCurves());
  `,
};

export default c;
