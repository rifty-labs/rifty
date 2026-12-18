# pnpm registry recording

Recorded 2026-12-17 from the public registry in the repository npm config.
`metadata.br` holds the 66 GET responses requested by pnpm 11.5.2 for its
update check and Express 5.3.0 graph. The 65 tarballs match the npm recording
byte for byte. The lockfile pins the pnpm distribution under tests.

To refresh, capture the metadata requests from a cold `add express` with
an isolated HOME and the manifest in [oracle.ts](../npm-express/oracle.ts).
Use pnpm's Accept header
`application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8, */*`.
Keep the response bodies intact. Pack them using the index and Brotli format
in [record.ts](../npm-express/record.ts). Verify the selected tarballs against
the matching npm archive before updating both recordings together.

## Request counts

pnpm 11.5.2 `pickPackage` checks memory before awaiting reads of the disk
mirror. Two parents can miss memory together, then one reads headers after
the other saved the metadata. `createNpmResolver` memoizes the full fetch
arguments. With this recording there are two possible keys per shared
dependency, one without `modified` and one with its recorded timestamp.
The latter sends `If-Modified-Since`. `fetchToStore` shares a single fetch
by package ID.

100 native cold installs on Node 24.16.0 gave 131–133 GETs. Only
`call-bind-apply-helpers`, `function-bind`, `get-intrinsic` and `call-bound`
repeated. The gate derives eligibility from the recorded graph. It requires
all 131 unconditional GETs exactly once on each host, allows at most one
matching revalidation per shared dependency and requires zero requests
on repeat, stale refusal and frozen restore.

The terminal test also serves the semver 7.8.4 fixture and the verified
pnpm tarball from the lane cache
(`tests/registry-locks/bu-pnpm`). The semver packument includes its
publication time from the full public registry response on 2026-12-17
so pnpm can check minimum release age.

Both specs put `fetchMinSpeedKiBps: 0` and `fetchWarnTimeoutMs: 3600000` in
the project's `pnpm-workspace.yaml` on both hosts: pnpm's slow-request and
slow-tarball warnings depend on machine load, not on the runtime.
