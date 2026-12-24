// Tokens and mail encrypted to a public key. jose 4 and 5 and openpgp 6 do it by node:crypto, jose 6 by
// Web Crypto, so each reads what the other wrote; `sealed.json` is what real Node wrote
// (`node seal.mjs write`). Every line is the same in Node.
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import * as jose6 from 'jose';
import * as jose4 from 'jose4';
import * as jose5 from 'jose5';
import * as openpgp from 'openpgp';

const pem = {
  rsa: 'rsa_private_2048.pem',
  ec: 'ec_p256_private.pem',
  x25519: 'x25519_private.pem',
};
const keys = {};
for (const [name, file] of Object.entries(pem)) {
  const key = createPrivateKey(readFileSync(file));
  keys[name] = {
    node: [createPublicKey(key), key],
    jwk: [createPublicKey(key).export({ format: 'jwk' }), key.export({ format: 'jwk' })],
  };
}
const enc = 'A256GCM';
const libraries = { jose4, jose5, jose6 };
const key = (library, kind, half) => (library === 'jose6' ? keys[kind].jwk : keys[kind].node)[half];
const seal = (library, alg, kind) =>
  new libraries[library].EncryptJWT({ sub: 'ada', by: library })
    .setProtectedHeader({ alg, enc })
    .encrypt(key(library, kind, 0));
const open = async (library, token, kind) =>
  (await libraries[library].jwtDecrypt(token, key(library, kind, 1))).payload;

const algorithms = [
  ...['RSA-OAEP', 'RSA-OAEP-256', 'RSA-OAEP-384', 'RSA-OAEP-512'].map((alg) => [alg, 'rsa']),
  ...['ECDH-ES', 'ECDH-ES+A128KW', 'ECDH-ES+A256KW'].flatMap((alg) => [
    [alg, 'ec'],
    [alg, 'x25519'],
  ]),
];
const users = [{ name: 'Ada', email: 'ada@example.com' }];
const newKey = (type) =>
  openpgp
    .generateKey({ ...type, userIDs: users, format: 'armored' })
    .then((made) => made.privateKey);
async function mail(armoredKey) {
  const mine = await openpgp.readPrivateKey({ armoredKey });
  const message = await openpgp.createMessage({ text: 'the report' });
  return openpgp.encrypt({ message, encryptionKeys: mine.toPublic(), signingKeys: mine });
}
async function read(armoredKey, armoredMessage) {
  const mine = await openpgp.readPrivateKey({ armoredKey });
  const { data, signatures } = await openpgp.decrypt({
    message: await openpgp.readMessage({ armoredMessage }),
    decryptionKeys: mine,
    verificationKeys: mine.toPublic(),
  });
  return `${data}, signed ${await signatures[0].verified}`;
}

if (process.argv[2] === 'write') {
  const sealed = { tokens: {}, mail: {} };
  for (const [alg, kind] of algorithms)
    for (const by of ['jose4', 'jose5'])
      sealed.tokens[`${by} ${alg} ${kind}`] = await seal(by, alg, kind);
  for (const [name, type] of [
    ['rsa', { type: 'rsa', rsaBits: 2048 }],
    ['nistP256', { type: 'ecc', curve: 'nistP256' }],
  ]) {
    const armoredKey = await newKey(type);
    sealed.mail[name] = [armoredKey, await mail(armoredKey)];
  }
  writeFileSync('sealed.json', `${JSON.stringify(sealed, null, 2)}\n`);
  process.exit();
}

const sealed = JSON.parse(readFileSync('sealed.json', 'utf8'));
for (const [alg, kind] of algorithms) {
  const read = [];
  for (const [by, to] of [
    ['jose4', 'jose6'],
    ['jose6', 'jose4'],
    ['jose5', 'jose6'],
    ['jose6', 'jose5'],
    ['jose4', 'jose5'],
  ])
    read.push(`${by}>${to} ${(await open(to, await seal(by, alg, kind), kind)).by}`);
  for (const by of ['jose4', 'jose5'])
    read.push(`node>${by} ${(await open(by, sealed.tokens[`${by} ${alg} ${kind}`], kind)).by}`);
  console.log(alg, kind, read.join(', '));
}
const other = await jose6.exportJWK(
  (await jose6.generateKeyPair('RSA-OAEP', { extractable: true })).privateKey,
);
await jose4
  .jwtDecrypt(
    await seal('jose4', 'RSA-OAEP', 'rsa'),
    createPrivateKey({ key: other, format: 'jwk' }),
  )
  .catch((error) => console.log('another key', error.code, error.message));

for (const [name, [armoredKey, armoredMessage]] of Object.entries(sealed.mail)) {
  console.log('openpgp', name, 'from Node:', await read(armoredKey, armoredMessage));
  console.log('openpgp', name, 'here:', await read(armoredKey, await mail(armoredKey)));
}
const made = await newKey({ type: 'rsa', rsaBits: 2048 });
console.log('openpgp, new RSA key:', await read(made, await mail(made)));
