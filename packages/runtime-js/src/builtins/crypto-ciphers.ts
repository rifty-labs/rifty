/**
 * `node:crypto`'s password hashing, HKDF, ciphers, RSA encryption, key generation and agreement: Node's own, in the on-demand
 * asset, as the keys of `crypto-keys.ts` are. Absent where the asset cannot be read (ADR-0623).
 */
import { kCustomPromisifyArgs } from '../internal/promisify-args.ts';
import { nodeCryptoAvailable } from '../node-crypto/load.ts';
import {
  Cipheriv,
  Decipheriv,
  DiffieHellman,
  DiffieHellmanGroup,
  ECDH,
  call,
} from './crypto-keys.ts';
import { lister } from './crypto-provider.ts';

/**
 * The asset's `getCiphers()`, answered without it: openpgp (in pnpm) asks at load. Node's list on x64
 * has four more, `aes-{128,256}-cbc-hmac-sha{1,256}`: TLS records by x86 instructions.
 */
const CIPHERS = `
  aes-128-cbc aes-128-ccm aes-128-cfb aes-128-cfb1 aes-128-cfb8 aes-128-ctr aes-128-ecb
  aes-128-gcm aes-128-ocb aes-128-ofb aes-128-xts aes-192-cbc aes-192-ccm aes-192-cfb aes-192-cfb1
  aes-192-cfb8 aes-192-ctr aes-192-ecb aes-192-gcm aes-192-ocb aes-192-ofb aes-256-cbc aes-256-ccm
  aes-256-cfb aes-256-cfb1 aes-256-cfb8 aes-256-ctr aes-256-ecb aes-256-gcm aes-256-ocb
  aes-256-ofb aes-256-xts aes128 aes128-wrap aes128-wrap-pad aes192 aes192-wrap aes192-wrap-pad
  aes256 aes256-wrap aes256-wrap-pad aria-128-cbc aria-128-ccm aria-128-cfb aria-128-cfb1
  aria-128-cfb8 aria-128-ctr aria-128-ecb aria-128-gcm aria-128-ofb aria-192-cbc aria-192-ccm
  aria-192-cfb aria-192-cfb1 aria-192-cfb8 aria-192-ctr aria-192-ecb aria-192-gcm aria-192-ofb
  aria-256-cbc aria-256-ccm aria-256-cfb aria-256-cfb1 aria-256-cfb8 aria-256-ctr aria-256-ecb
  aria-256-gcm aria-256-ofb aria128 aria192 aria256 camellia-128-cbc camellia-128-cfb
  camellia-128-cfb1 camellia-128-cfb8 camellia-128-ctr camellia-128-ecb camellia-128-ofb
  camellia-192-cbc camellia-192-cfb camellia-192-cfb1 camellia-192-cfb8 camellia-192-ctr
  camellia-192-ecb camellia-192-ofb camellia-256-cbc camellia-256-cfb camellia-256-cfb1
  camellia-256-cfb8 camellia-256-ctr camellia-256-ecb camellia-256-ofb camellia128 camellia192
  camellia256 chacha20 chacha20-poly1305 des-ede des-ede-cbc des-ede-cfb des-ede-ecb des-ede-ofb
  des-ede3 des-ede3-cbc des-ede3-cfb des-ede3-cfb1 des-ede3-cfb8 des-ede3-ecb des-ede3-ofb des3
  des3-wrap id-aes128-CCM id-aes128-GCM id-aes128-wrap id-aes128-wrap-pad id-aes192-CCM
  id-aes192-GCM id-aes192-wrap id-aes192-wrap-pad id-aes256-CCM id-aes256-GCM id-aes256-wrap
  id-aes256-wrap-pad id-smime-alg-CMS3DESwrap sm4 sm4-cbc sm4-cfb sm4-ctr sm4-ecb sm4-ofb
`;

const getCiphers = lister(CIPHERS, []);

type Name = Parameters<typeof call>[0];
/** Node's function `name`, taking `length` declared arguments; `new` calls it too (openpgp 6 does). */
function forward(name: Name, length: number) {
  function forwarded(...args: unknown[]): unknown {
    return call(name, args);
  }
  return Object.defineProperties(forwarded, {
    name: { value: name, configurable: true },
    length: { value: length, configurable: true },
  });
}

/** Node's are arrows without a name. */
const rsa = (name: Name) => (key: unknown, buffer: unknown) => call(name, [key, buffer]);

const generateKeyPair = forward('generateKeyPair', 3);
Object.defineProperty(generateKeyPair, kCustomPromisifyArgs, {
  value: ['publicKey', 'privateKey'],
});

const createDiffieHellmanGroup = forward('createDiffieHellmanGroup', 1);

export const cryptoCiphers = nodeCryptoAvailable
  ? {
      Cipheriv,
      Decipheriv,
      createCipheriv: forward('createCipheriv', 4),
      createDecipheriv: forward('createDecipheriv', 4),
      DiffieHellman,
      DiffieHellmanGroup,
      ECDH,
      createDiffieHellman: forward('createDiffieHellman', 4),
      createDiffieHellmanGroup,
      createECDH: forward('createECDH', 1),
      diffieHellman: forward('diffieHellman', 2),
      getDiffieHellman: createDiffieHellmanGroup,
      privateDecrypt: rsa('privateDecrypt'),
      privateEncrypt: rsa('privateEncrypt'),
      publicDecrypt: rsa('publicDecrypt'),
      publicEncrypt: rsa('publicEncrypt'),
      generateKey: forward('generateKey', 3),
      generateKeyPair,
      generateKeyPairSync: forward('generateKeyPairSync', 2),
      generateKeySync: forward('generateKeySync', 2),
      getCipherInfo: forward('getCipherInfo', 2),
      getCiphers,
      hkdf: forward('hkdf', 6),
      hkdfSync: forward('hkdfSync', 5),
      pbkdf2: forward('pbkdf2', 6),
      pbkdf2Sync: forward('pbkdf2Sync', 5),
      scrypt: forward('scrypt', 4),
      scryptSync: forward('scryptSync', 3),
    }
  : { getCiphers };
