# TLS between a project's programs: the study behind ADR-0739

| file | gives |
|---|---|
| `build.mjs`, `probe.cc` | `node-crypto.wasm`'s code today and with OpenSSL's TLS: 701,356 and 884,918 B gzip |
| `handshake.mjs` | that TLS with itself, with Node's client and with Node's server; its times |
| `cold.mjs` | read, compile and start of both files in Chromium |
| `seen-by-a-program.cjs` | what a program can tell of a TLS server, asked of Node |
| `programs.mjs` | the programs of the ADR's first table: files and command lines |
