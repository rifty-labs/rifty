---
area: npm-client
status: draft
title: The bcrypt shim answers some inputs unlike native bcrypt 6.0.0
created: 2026-12-31
why: a project with `bcrypt` gets `bcrypt.js` over `bcryptjs@3.0.3`. It stores a hash native bcrypt does not reproduce for a string with a lone surrogate, or of 255+ bytes under a `$2a$` or `$2$` salt; a cost of 31, and rounds above it, run 2^31 rounds where native refuses at once or takes the low 8 bits; a malformed 60-character hash makes `compare` fail where native answers `false`; a call without a salt hashes or never calls back; negative, infinite, or fractional rounds, a cost that is not two digits, data of 128 MiB and more, `$2$`/`$2y$`, `genSalt`'s minor, `getRounds` of a non-hash and the argument errors differ too.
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
| `hashSync(<255 unlike ASCII chars>, $2a$)` | `…uuM3Xr2YrU5dn20m.aE9N8Q674gj70zmK` (`key_len` is 8 bits, the NUL counted: from 255 bytes it wraps; differs where the kept length is under 72) | the hash of the first 72 bytes. A `Buffer` hashes as native |
| `hashSync(<256 unlike ASCII chars>, $2$)` | the same wrap, no NUL counted: from 256 bytes | the hash of the first 72 bytes. A `Buffer` hashes as native |
| `compareSync('a', <a $2b$31$ hash>)`, `hashSync('a', 32)` (cost 31), `hashSync('a', 260)` | at once: `false`, throws `Invalid salt. …` (`ValidateSalt`: `1 << 31` is negative), a `$2b$04$…` hash | 2^31 rounds: the sync form holds the thread |
| `compareSync('a', 'x'.repeat(60))`, a `$2x$` hash; `compare` alike | `false` | throws `Invalid salt version: xx`, `Invalid salt revision: x$`; `compare` rejects |
| `compareSync('a', <its $2$ hash, 59 characters>)` | `true` | `false` |
| `hashSync('a')` | throws `data and salt arguments required` | `$2b$10$…` |
| `hash('a', cb)`, `compare('a', cb)` | `cb(Error)` | `cb` never called, the returned promise rejects |
| `hash('a', $2b$, 5)`, `genSalt('4')` | rejects | throws at the call |
| `genSaltSync(4.5)`, `hashSync('a', 4.5)` | `$2b$04$…`, a hash | `$2b$04.5$…`, throws `Missing salt rounds` |
| `genSaltSync(-1)`, `genSaltSync(Infinity)`, `genSaltSync(260)` | `$2b$31$…`, `$2b$04$…`, `$2b$04$…` (rounds kept in 8 bits: 256 and more differ when those are under 31) | `$2b$04$…`, `$2b$31$…`, `$2b$31$…` |
| `hashSync('a', -1)` | throws `Invalid salt. …` | `$2b$04$…` |
| `genSalt(null)` | `$2b$10$…` | throws `illegal arguments: object` |
| `hashSync('a', '$2b$0a$…')`, `hashSync('a', '$2b$4a$…')` | throws `Invalid salt. …`, a `$2b$04$…` hash (`atoi`) | `$2b$NaN$…` for both |
| `compareSync('a', <its $2b$ hash> + '\0x')` | `true` (`strcmp`) | `false` |
| `hashSync(<128 MiB>, $2b$)`, a string or a `Buffer`, rounds for a salt too; `compareSync` | a hash; an answer | throws `Invalid array length` (every byte goes into an array, 72 are used). One byte less, or a `Buffer` under `$2a$`: as native |
| `hashSync('a', '$2b$04$a*c…')` | a hash | throws `Illegal salt length: 0 != 16` |
| `getRounds('no')`, `getRounds('$2b$00$')` | throws `invalid hash provided` | `NaN`, `0` |
| `genSalt('4', cb)` | `cb(Error)` | throws at the call |
| `hashSync('a', '$1$04$…')` | a `$2$04$…` hash | throws `Invalid salt version: $1` |
| `hash(buffer, 4)`, the buffer changed right after | the hash of the changed bytes (read after `genSalt`) | the hash of the bytes at the call |
| `hashSync('a', $2y$)` | throws `Invalid salt. Salt must be in the form of: $Vers$log2(NumRounds)$saltvalue` | `$2y$04$…MFdJu9yVgmagVAIC24fOZkaFqd3s9JC` |
| `compareSync('a', <that $2y$ hash>)` | `false` | `true` |
| `genSaltSync(4, 'a')`, `genSalt(4, 'a')` | `$2a$04$…` | `$2b$04$…` (bcryptjs: 2nd argument is `seed_length`) |
| `genSaltSync(4, 'y')` | throws `minor must be either "a" or "b"` | `$2b$04$…` |
| `hashSync(new Uint8Array([97]), $2b$)` | throws `data must be a string or Buffer and salt must either be a salt string or a number of rounds` | throws `Illegal arguments: object, string` |
| `hashSync(null, $2b$)` | throws `data and salt arguments required` | throws `Illegal arguments: object, string` |
| `compareSync(1, <$2b$ hash>)` | throws `data must be a string or Buffer and hash must be a string` | throws `Illegal arguments: number, string` |
| `hashSync('a', 'no')` | throws `Invalid salt. Salt must be in the form of: …` | throws `Invalid salt version: no` |

Native's checks live in its own `bcrypt.js` (JS) and `src/bcrypt_node.cc` (`ValidateSalt`, `Napi::String`
UTF-8); the shim replaces that `bcrypt.js` whole. Compat row: `docs/public/compat/incompatible-packages.md`
`bcrypt` (⚠️).
