### Added

- Programs in the isolated Workbench start any command synchronously; the owner runs it under the project's package admission and mutation guard.

### Fixed

- A dev server's own process runs `exec('git …')` and other shell commands. Before, they were `ENOENT`.
