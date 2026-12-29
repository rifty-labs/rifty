- The no-COI recipe `rifty.shadow-substitution.esbuild.v2` installs `esbuild-wasm`'s own command. The catalog digest changes:
  `npm install` writes the trace of an earlier rifty's `package-lock.json` anew, versions kept; a dependency snapshot an
  earlier rifty made is refused by name: make it again.
