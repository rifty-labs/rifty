- `cypress` installs, without its desktop app; `npm install` ended with `Platform: "rifty" is not supported.`
- Without cross-origin isolation `npm install ssh2` works, and the install script of an optional package that meets a gap
  of rifty no longer ends `npm install`: the package is left out, as npm leaves it.
- Without cross-origin isolation `require('sharp')` throws an error that names shared memory; it was
  `sharp.libvipsVersion is not a function`.
- When the install script of `puppeteer` fails, `npm install` names `PUPPETEER_SKIP_DOWNLOAD=1`.
