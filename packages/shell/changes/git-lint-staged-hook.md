### Added

- Run lint-staged 16 and 17 by hand or from a Husky 9 pre-commit hook. Preserve partial edits and restore the index after a failed task.

### Fixed

- `git apply` writes through no symbolic link, as git: it changed the file behind the link.
