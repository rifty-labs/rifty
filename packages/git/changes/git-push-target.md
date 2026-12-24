### Fixed

- `push()` without a `remoteRef` sends a branch to the branch of the same name. Before, one that follows `origin/main` was written into `main` on the server. Without a `ref` it follows `push.default`, and throws `PushRefusal` where git refuses; without a `remote` it takes the one git takes, not always `origin`.
- `push()` answers the refs it wrote on the server.
