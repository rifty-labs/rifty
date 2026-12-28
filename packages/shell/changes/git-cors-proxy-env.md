### Fixed

- `git clone`, `fetch`, `pull`, `push` and `ls-remote` honor the command’s `RIFTY_GIT_CORS_PROXY`. An empty value disables the proxy.
- `git ls-remote <url>` from a subdirectory uses the repository’s saved proxy.
