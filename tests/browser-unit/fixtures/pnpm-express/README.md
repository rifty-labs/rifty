# pnpm registry recording

Recorded 2026-12-17 from the public registry in the repository npm config.
`metadata.br` holds the 66 GET responses requested by pnpm 11.5.2 for its
update check and Express 5.3.0 graph. The 65 tarballs match the npm recording
byte for byte. The lockfile pins the pnpm distribution under tests.

To refresh, capture the metadata requests from a cold `install express` with
an isolated HOME and the manifest in [oracle.ts](../npm-express/oracle.ts).
Use pnpm's Accept header
`application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8, */*`.
Keep the response bodies intact. Pack them using the index and Brotli format
in [record.ts](../npm-express/record.ts). Verify the selected tarballs against
the matching npm archive before updating both recordings together.
