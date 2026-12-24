### Added

- `AuthenticationFailedError`: the server refused the login of the address. Its message is git's and holds no login.
- `push({ tags })` sends tags after `ref`, or alone, in one command: the server asks for the login of the address once.

### Fixed

- The login of an `https://name:password@host/…` address goes to the server only after a 401, as from git; to the page's own origin at once, as before, or the browser would open its login window. An outdated one no longer stops the reading of a public repository.
