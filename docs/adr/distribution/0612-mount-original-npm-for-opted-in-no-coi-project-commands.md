# ADR 0612: Mount original npm for opted-in no-COI project commands

Status: Accepted
Date: 2026-12

## Context

A script can read npm synchronously or invoke it through another shell. Terminal-only dispatch misses both. Writing npm into the project also exposes its files to persistence, recovery and project tools.

## Decision

- Provisional `toolchain.npmImageUrl` opts a new SDK sandbox into original npm and npx. Protocol v9 rejects mismatched workers. Default mode keeps npm-client. Original npm mode refuses host npm-client installs.
- Ship one separate same-origin gzip asset. Generate from the pinned upstream tgz including its licenses, reconstruct bin links from the manifests and compare to a clean offline global install of that tgz on Node. Node 24.16.0 itself bundles npm 11.13.0. Pin the decoded image digest in the Worker.
- Before the first project command per Worker, use the existing command busy slot and Stop signal. Fetch under bounds, verify, then mount. Failure runs no command and leaves the next attempt free to load. No synchronous network.
- Index byte slices under the link view. Keep npm's tree and both links read-only, global siblings in ordinary sandbox storage. Recovery walks the underlying store. Child processes see the owner's mounted view. Remove both command registrations in this mode. Script shells inherit project command admission through child transport.
- End outstanding node:http requests on process exit, including npm’s background update check. A completed command retains its status and recovery tree.
- Check for client claims once before mounting. The host install is the only subsequent claim issuer. Reject it in original npm mode. Absolute paths and scripts can reach any project. Upstream ci can remove dependencies before failing to unlink the protected claim (ADR-0307).

## Consequences

A cold opted-in Worker pays for npm even for a non-npm command. A replacement Worker verifies again. An offline first command needs a locally served image. No npm self-update, adapter bindings or automatic migration. The default switch remains separate.
