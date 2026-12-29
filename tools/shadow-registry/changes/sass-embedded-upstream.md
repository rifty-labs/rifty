- The recipe `rifty.shadow-substitution.sass-embedded.v2` follows the requested version (ADR-0344), with the dependencies
  the manifest of that `sass` names, less `@parcel/watcher`. The catalog digest changes: `npm install` writes the trace of
  an earlier rifty's `package-lock.json` anew, versions kept; a dependency snapshot an earlier rifty made is refused by
  name: make it again.
- Over a `sass` before 1.70 `require('sass-embedded')` has no `Compiler`, `AsyncCompiler`, `initCompiler`,
  `initAsyncCompiler`, as the native package.
- `sass-embedded` compiles with a `logger` that has no `warn`: Sass writes the warning itself, as natively. It threw.
