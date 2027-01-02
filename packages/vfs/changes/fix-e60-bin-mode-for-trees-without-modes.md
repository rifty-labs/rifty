### Fixed

- A project whose OPFS replica was saved before modes were stored (2026-12-10) opens its `node_modules/.bin` launchers executable (0o755), as npm writes them: `which` and `command -v` find them again. Its other files open 0o644, directories 0o755; a recorded mode is kept.
