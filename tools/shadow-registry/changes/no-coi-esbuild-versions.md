- The no-COI recipe `rifty.shadow-substitution.esbuild.v2` follows the requested version, as the COI one does. The catalog
  digest changes: `npm install` writes the trace of an earlier rifty's `package-lock.json` anew, versions kept; a
  dependency snapshot an earlier rifty made is refused by name: make it again.
