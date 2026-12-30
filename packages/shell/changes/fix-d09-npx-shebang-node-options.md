### Fixed

- `npx <bin>` and `npx <package>` of an installed package start its program by its `#!` line, as typing its name does: node options there (`#!/usr/bin/env -S node --require ./setup.cjs`, `--import`, `--no-warnings`) are no longer dropped, and a sh or bash program runs. A `#!` form the shell refuses by name (`#!/usr/bin/node --flag`, `env -S NAME=value node`) is refused under `npx` too, not run without it.
