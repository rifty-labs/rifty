/** A build assembles argv from a target, a release tag and paths with spaces. */
export const build = {
  'package.json': JSON.stringify({
    name: 'build-argv',
    private: true,
    scripts: { build: 'bash build.sh v3.14 "src/one two.js" src/main.js' },
  }),
  'build.sh': `#!/usr/bin/env bash
set -euo pipefail
if [[ ! $OSTYPE == linux* || ! $1 =~ ^v([0-9]+)\\.([0-9]+)$ ]]; then exit 3; fi
release="\${BASH_REMATCH[1]}:\${BASH_REMATCH[2]}"
shift
declare -a sources=("$@")
compile() {
  local flags=("--target=$OSTYPE")
  IFS=: read -ra version <<< "$release"
  if [[ -v version[1] && \${version[0]} -ge 3 ]]; then
    flags+=(--modern "--version=\${version[0]}.\${version[1]}")
  fi
  node bundle.mjs "\${flags[@]}" "\${sources[@]}"
}
compile
`,
  'bundle.mjs': `import {writeFileSync} from 'node:fs'
writeFileSync('build.json', JSON.stringify(process.argv.slice(2))+'\\n')
`,
};
export const terminal = 'a=(one "two words"); [[ $OSTYPE == linux* && -v a[1] ]] && echo "${a[1]}"';
export const output =
  '["--target=linux-gnu","--modern","--version=3.14","src/one two.js","src/main.js"]\n';
