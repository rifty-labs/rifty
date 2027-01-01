# Reproduce: past a file that does not start (C2, C4, C5)

Rows of `packages/shell/fixtures/path-search-sweep` (key: first kind|mode|second|caller|line; trees in
`cases.mts`). Real: its `capture.sh` (bash 5.3.9; dash 0.5.12, coreutils 9.4 of CI's runner image);
rifty: `rifty.mts` on 746e7d5b3d. `/work` is the tree's directory.

## C2

- `abs dir|x|none|sh -c|run`: `first/pick` is `#!/work/idir` (a directory), 0o755; `PATH=first:second:…`; `sh -c "pick a"`
  - real: status=126 stderr="sh: 1: pick: Permission denied\n"
  - rifty: status=127 stderr="sh: 1: pick: not found\n"
- `abs no x|x|broken|bash>env -i|run`: `#!/work/plain` (a file without its bit); `second/pick` broken; `env -i PATH=first:second:/bin pick a`
  - real: status=126 stderr="env: 'pick': Permission denied\n"
  - rifty: status=127 stderr="env: 'pick': No such file or directory\n"
- `abs dir|x|none|spawn|run`: as the first row; `child_process.spawn("pick", ["a"])`
  - real: error="EACCES"
  - rifty: error="ENOENT"

## C4

- `abs absent|x|ok|npm run|run`: `w/node_modules/.bin/pick` is `#!/no/such`, `/work/node_modules/.bin/pick` good; `w/package.json` `"go": "pick a"`; `npm --silent run go` in `w`
  - real: status=0 stdout="SECOND a\n"
  - rifty: status=127 stderr="sh: 1: pick: not found\n"
- `bash CR|x|ok|npm run cd|run`: the same with `#!/bin/bash\r`; `"go": "cd sub; pick a"`
  - real: status=0 stdout="SECOND a\n"
  - rifty: status=127 stderr="sh: 1: pick: not found\n"

## C5

- `abs absent|x|ok|npx|run`: as C4; `npx --no-install pick a` in `w`
  - real: status=0 stdout="SECOND a\n"
  - rifty: status=127 stderr="pick: /no/such: bad interpreter: No such file or directory\n"
- `abs dir|x|none|npx|run`: `.bin/pick` is `#!/work/idir`, no second
  - real: status=126 stderr="sh: 1: pick: Permission denied\n"
  - rifty: status=127 stderr="pick: /work/idir: bad interpreter: No such file or directory\n"

