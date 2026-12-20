import { cryptoExports, withNodeNames } from '@riftydev/io';

/** No curve: no ECDH/ECDSA here. openpgp 6.3.3 (in pnpm 11.29.1) reads it at load, picks JS curves. */
export function getCurves(): string[] {
  return [];
}

/** 0: no FIPS provider, as Node without one. */
export function getFips(): 0 {
  return 0;
}

/** Absent: node-forge 1.4.5 picks Node's RSA keygen (`lib/rsa.js` `_detectNodeCrypto`) and pbkdf2
 * (`lib/pbkdf2.js`), public-encrypt 4.0.3 Node's RSA en/decrypt, by presence; their JS runs in rifty. */
const DETECTED = [
  'pbkdf2',
  'pbkdf2Sync',
  'generateKeyPair',
  'generateKeyPairSync',
  'privateDecrypt',
  'privateEncrypt',
  'publicDecrypt',
  'publicEncrypt',
];

/** `node:crypto`'s module: rifty's members, the two above, Node's other names (ciphers, KDFs, keys,
 * sign/verify, DH, primes) each a named throw, bar `DETECTED` (ADR-0623). */
export function withCryptoNodeNames<T extends object>(members: T) {
  return withNodeNames(
    'crypto',
    { ...members, getCurves, getFips },
    cryptoExports,
    "rifty's node:crypto is a sync hash and random subset",
    DETECTED,
  );
}
