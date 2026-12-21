import { npmTreeFiles } from '../../src/npm-tree-files.ts';
import type { ParityCase } from '../../src/types.ts';

const FIXTURE = new URL('../../fixtures/npm/node-forge/', import.meta.url);

/**
 * ADR-0623 (rejected design): node-forge 1.4.5 picks Node's crypto by presence (`lib/rsa.js`
 * `_detectNodeCrypto`: `typeof crypto[fn] === 'function'`; `lib/pbkdf2.js`: `crypto.pbkdf2 && …`),
 * else its own JS. Rifty has neither RSA keygen nor pbkdf2: the names stay off the module object and
 * forge's JS runs; a throwing stand-in would break it (selfsigned 2 → webpack-dev-server 4 `--https`). Keys are random: only
 * their size and a sign/verify round trip are printed.
 */
const c: ParityCase = {
  setup: { files: npmTreeFiles(FIXTURE, 'v1') },
  code: `
    const forge = require('node-forge');
    const hex = forge.util.bytesToHex;
    console.log('pbkdf2 sha1', hex(forge.pkcs5.pbkdf2('password', 'salt', 1000, 16)));
    console.log('pbkdf2 sha256', hex(forge.pkcs5.pbkdf2('password', 'salt', 1000, 16, 'sha256')));
    const { privateKey, publicKey } = forge.pki.rsa.generateKeyPair({ bits: 512, e: 0x10001 });
    const md = forge.md.sha256.create().update('hello', 'utf8');
    const signature = privateKey.sign(md);
    console.log('rsa', privateKey.n.bitLength(), publicKey.verify(md.digest().bytes(), signature));
  `,
};

export default c;
