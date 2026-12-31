export const BCRYPT_SHIM = `// rifty: bcrypt's API over bcryptjs; its own bindings are native (shadow registry, install-time)
const bcryptjs = require('bcryptjs');
const { genSaltSync, genSalt, getRounds } = bcryptjs;

// bcrypt hashes a Buffer's bytes as they are, bcryptjs a string's UTF-8 only. A Buffer goes, as a
// latin1 string, to a copy of bcryptjs whose one encoder takes each char as one byte.
const ENCODER = 'function utf8Array(string) {';
let bytewise;
function forBytes() {
  if (bytewise) return bytewise;
  const file = require.resolve('bcryptjs');
  const text = require('fs').readFileSync(file, 'utf8');
  if (text.split(ENCODER).length !== 2) {
    const error = new Error('Not implemented: shadow-registry.bcrypt.buffer (no one ' + ENCODER + ' in ' + file + ')');
    error.name = 'NotImplementedError';
    throw error;
  }
  const copy = { exports: {} };
  const source = text.replace(ENCODER, ENCODER + ' return Array.from(string, (c) => c.charCodeAt(0));');
  new Function('exports', 'require', 'module', source)(copy.exports, require, copy);
  return (bytewise = copy.exports);
}
const over = (data) => (data instanceof Buffer ? forBytes() : bcryptjs);
// Native keeps a key's length in 8 bits for $2a$, its NUL included, and for $2$, which has none; a key
// repeats to 72 bytes.
function text(data, salt) {
  if (!(data instanceof Buffer)) return data;
  const minor = typeof salt === 'string' && /^\\$2(a?)\\$/.exec(salt);
  const length = data.length + (minor ? minor[1].length : 0);
  const kept = minor ? length & 255 : length;
  if (kept === length || kept >= 72) return data.toString('latin1');
  return Buffer.alloc(72, data.subarray(0, kept || 1)).toString('latin1');
}

function hashSync(data, salt) {
  return over(data).hashSync(text(data, salt), salt);
}
function hash(data, salt, cb) {
  return over(data).hash(text(data, salt), salt, cb);
}
function compareSync(data, hash) {
  return over(data).compareSync(text(data, hash), hash);
}
function compare(data, hash, cb) {
  return over(data).compare(text(data, hash), hash, cb);
}

module.exports = {
  genSaltSync,
  genSalt,
  hashSync,
  hash,
  compareSync,
  compare,
  getRounds,
};
`;
