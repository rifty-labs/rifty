---
area: npm-client
status: draft
title: The bcrypt shim answers four kinds of input unlike native bcrypt 6.0.0
created: 2026-12-31
why: a project with `bcrypt` gets `bcrypt.js` over `bcryptjs@3.0.3`; for a string with a lone surrogate it stores a hash native bcrypt does not reproduce, with a `$2y$` salt it hashes where native throws and verifies where native answers `false`, `genSaltSync` ignores the minor version (`genSalt` is the same bcryptjs export, not probed), and its argument errors read differently.
user_story: As a developer whose registration code hashes user input with `bcrypt`, I want the hash rifty stores to verify under native bcrypt, but today a password with a lone surrogate hashes to another string.
sources: [docs/backlog/npm-client/reference/bcrypt-shim-native-divergences-probe.mjs, docs/backlog/npm-client/reference/bcrypt-shim-native-divergences-probe.out]
code: [tools/shadow-registry/src/bcrypt-shim.ts, docs/public/compat/incompatible-packages.md]
---

## Context

Found during D15 (a `Buffer` input; fixed there). Probe on the host, Node 24.16.0, native `bcrypt@6.0.0`
vs the shim text over `bcryptjs@3.0.3` (`node --experimental-strip-types ../../docs/backlog/npm-client/reference/bcrypt-shim-native-divergences-probe.mjs`
from `tools/shadow-registry`), salt `$2<v>$04$abcdefghijklmnopqrstuu`:

| Call | native | shim |
|---|---|---|
| `hashSync('a\uD800b', $2b$)` | `…uuubq4By60y05tjUY9lQYIgocJ/GauB3W`, = hash of `Buffer [61 EF BF BD 62]` (U+FFFD) | `…uuC3Ae3zgho0eZWLdNV5df1fa/AGqaPmG`, = hash of `Buffer [61 ED A0 80 62]` (bcryptjs `utf8Array`) |
| `hashSync('a', $2y$)` | throws `Invalid salt. Salt must be in the form of: $Vers$log2(NumRounds)$saltvalue` | `$2y$04$…MFdJu9yVgmagVAIC24fOZkaFqd3s9JC` |
| `compareSync('a', <that $2y$ hash>)` | `false` | `true` |
| `genSaltSync(4, 'a')` | `$2a$04$…` | `$2b$04$…` (bcryptjs: 2nd argument is `seed_length`) |
| `genSaltSync(4, 'y')` | throws `minor must be either "a" or "b"` | `$2b$04$…` |
| `hashSync(new Uint8Array([97]), $2b$)` | throws `data must be a string or Buffer and salt must either be a salt string or a number of rounds` | throws `Illegal arguments: object, string` |
| `hashSync(null, $2b$)` | throws `data and salt arguments required` | throws `Illegal arguments: object, string` |
| `compareSync(1, <$2b$ hash>)` | throws `data must be a string or Buffer and hash must be a string` | throws `Illegal arguments: number, string` |
| `hashSync('a', 'no')` | throws `Invalid salt. Salt must be in the form of: …` | throws `Invalid salt version: no` |

Checked and equal: `$2a$` with 254/255-byte keys (native's 8-bit `key_len`) hashes alike on both sides.

Native's checks live in its own `bcrypt.js` (JS) and `src/bcrypt_node.cc` (`ValidateSalt`, `Napi::String`
UTF-8); the shim replaces that `bcrypt.js` whole. Compat row: `docs/public/compat/incompatible-packages.md`
`bcrypt` (⚠️, names these four).
