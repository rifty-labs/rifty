- **`package-lock.json` of `lockfileVersion` 2 (npm 7 and 8) installs**, for `install`, `ci` and
  `uninstall`; it was refused with `npm-client.lockfile.v2`. As in npm 11 the version stays 2, and npm's own
  code writes the `dependencies` section for older npms. Version 1 is still refused by name.
