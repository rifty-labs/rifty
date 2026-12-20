---
area: runtime-js
status: draft
title: sshpk 1.18.0 EC key parse/serialize fail an assert-plus buffer check in rifty
created: 2026-12-20
why: in one probe sshpk's EC Diffie-Hellman (pure-JS path, taken while `crypto.createECDH` was absent), pkcs8 serialization and PEM parse threw in rifty where Node succeeded
user_story: As a developer using sshpk 1.18.0 (http-signature, request) with an ECDSA key in rifty, I want `parsePrivateKey(pem)` and `key.toString('pkcs8')` to work as in Node, but in the 2026-12-20 probe they threw `AssertionError: undefined (buffer) is required`
sources: [parity-runner probe 2026-12-20 on t3/builtin-export-names-link (in-process rifty vs Node v24.16.0), sshpk 1.18.0 lib/dhe.js:19, ADR-0623]
code: [packages/runtime-js/src/builtins/crypto.ts, packages/runtime-js/src/builtins/buffer.ts]
---

## Context

Probe (2026-12-20, parity runner, cjs case over sshpk 1.18.0's npm closure — asn1 0.2.6,
assert-plus 1.0.0, bcrypt-pbkdf 1.0.2, dashdash 1.14.1, ecc-jsbn 0.1.2, getpass 0.1.7, jsbn 0.1.1,
safer-buffer 2.1.2, tweetnacl 0.14.5; original tarballs, npm 11.21.3 lock), run before ADR-0623
made `crypto.createECDH` present:

| step (nistp256) | Node v24.16.0 | rifty |
|---|---|---|
| `generatePrivateKey('ecdsa', { curve: 'nistp256' })` | `[ 'ecdsa', 'nistp256', 256 ]` | same |
| `g.createDH().computeSecret(h.toPublic())`, both ways | 64 hex chars, equal | `AssertionError: undefined (buffer) is required` |
| `g.createDH().generateKey()` | `[ 'ecdsa', 'nistp256', 256 ]` | same `AssertionError` |
| `g.toString('pkcs8')`, `g.toPublic().toString('ssh')` | PEM, `ecdsa-sha2-nistp256` | same `AssertionError` |
| `parsePrivateKey(<Node-made pkcs8 PEM>, 'pem')` | `nistp256` | `KeyParseError … undefined (buffer) is required` |

Parse stack: assert-plus `_toss` ← sshpk `lib/utils.js:251` `mpNormalize` ←
`lib/formats/pkcs8.js:35` `readMPInt` ← `readPkcs8ECDSAPrivate` ← `lib/formats/pem.js:230`. Node
took `createECDH` for DH (`lib/dhe.js:19` `CRYPTO_HAVE_ECDH = (crypto.createECDH !== undefined)`),
rifty the ecc-jsbn path; parse does not depend on that choice. Since ADR-0623 `createECDH` is
present in rifty, so sshpk takes Node's path and DH would end in `NotImplementedError('crypto.createECDH')`
(not re-probed); parse/serialize after ADR-0623: not re-probed. The message's `undefined` is
assert-plus 1.0.0's missing argument name (`'%s (%s) is required'`; `mpNormalize` calls
`assert.buffer(buf)` without one): the value is some non-Buffer, not necessarily `undefined`.
Probe case and fixture: not committed (kept in the discovering session's scratchpad); rebuild from
this table. Cause not located.

## Question

What non-Buffer value reaches sshpk's `mpNormalize` in rifty where Node passes a Buffer, and which
rifty builtin behavior produces it?

## Challenge

challenge: none — factual capture (README §Challenge).
