---
area: runtime-js
status: draft
title: "COI: readdirSync of a directory with some 13 000 files throws"
created: 2026-12-25
why: the owner's answer is larger than the 1 MiB ring between it and the program, so an ordinary listing ends the program where Node returns it
user_story: As a developer whose program lists a directory of generated files, I want `fs.readdirSync(dir)` to return them, but today it throws RingPayloadTooLargeError
sources: [https://github.com/rifty-labs/rifty/pull/1535]
code: [packages/kernel/src/ipc/sab-ring.ts, packages/runtime-js/src/builtins/fs-errors.ts]
---

## Context

- Chromium, Workbench: a program lists `node_modules/many` while 40 000 files are placed there, names `f0.js`…
  `Uncaught RingPayloadTooLargeError: SAB ring payload (1351731 bytes) exceeds capacity (1048576 bytes)`, exit code 1.
  Listings of up to 13 248 names came through.
- The error's `code` is `ERINGPAYLOAD`, unknown to Node; it names nothing the user did.

## Question

An answer in parts, or a ring that grows for one answer (ADR-0084 made the capacity configurable)? What other
answers are as large (`readdirSync` with `recursive`)?
