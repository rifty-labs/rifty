### Fixed

- No-COI `toolchain.install` takes `ignore-scripts=true` from the project's, the user's or the global `.npmrc`, as npm 11.21.3 does: a required or optional package with an install script, a `file:` directory with one and a project with a script of its own are installed without running it. Before, the install was refused with `npm-client.lifecycle.<name>`, or the optional package was left out.
