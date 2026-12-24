export const BCRYPT_SHIM = `// rifty: bcrypt's API over bcryptjs; its own bindings are native (shadow registry, install-time)
const { genSaltSync, genSalt, hashSync, hash, compareSync, compare, getRounds } = require('bcryptjs');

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
