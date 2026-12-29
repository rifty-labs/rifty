- `sass-embedded` installs at the version the project asks for or its lock pins, over `sass` of the same version. Only the
  literal `1.100.0` did: Angular 22's exact 1.108.2, Vite's `^1.70.0` and any range ended as `Not implemented:
  sass-embedded.version`. `npm install` of a new Angular 22.3 project passes in a cross-origin isolated page.
- A `package-lock.json` that lost a dependency of what stands in for `esbuild` or `sass-embedded` is refused with
  `EBROKENLOCK`, before anything is written.
