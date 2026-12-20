/** No curve: no ECDH/ECDSA here, as `getCiphers()` lists no cipher. openpgp 6.3.3 (in pnpm 11.29.1)
 * calls it at load and picks its JS curves. */
export function getCurves(): string[] {
  return [];
}

/** 0: no FIPS provider, as Node without one. */
export function getFips(): 0 {
  return 0;
}

/** `node:crypto`'s provider facts: what rifty's crypto offers beyond hashes and random. */
export const cryptoProvider = { getCurves, getFips };
