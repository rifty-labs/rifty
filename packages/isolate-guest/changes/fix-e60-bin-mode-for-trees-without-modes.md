### Fixed

- A v1 filesystem snapshot (written before modes were kept) restores a file directly under a `node_modules/.bin` with 0o755, as npm writes it; its other files 0o644. v2 snapshots keep every mode as recorded.
