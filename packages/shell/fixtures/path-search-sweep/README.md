# PATH-search sweep (B39)

Every caller (bash, sh, the terminal, `spawn`, `env`, `xargs`, `timeout`, `npm run`, `npx`, a git
hook, `which`, `command -v`) × a first `pick` on `PATH` of each `#!` kind and mode × a second of each
kind: 37696 rows. The representative rows with recorded answers are a test
(`tests/bash-path-interpreter.test.ts`); this is the whole, run by hand before a change to finding
or starting a file.

```sh
out=$(mktemp -d)
packages/shell/fixtures/path-search-sweep/capture.sh /path/to/bash-5.3.9 "$out"   # the real tools
npx tsx packages/shell/fixtures/path-search-sweep/rifty.mts "$out/base.json" /path/to/main-checkout
npx tsx packages/shell/fixtures/path-search-sweep/rifty.mts "$out/pr.json"
node packages/shell/fixtures/path-search-sweep/compare.mts "$out" "$out/base.json" "$out/pr.json" [--text]
```

- `capture.sh`: GNU bash 5.3.9 (the project's, ADR-0093), node 24.16.0 and its npm 11.21.3; the
  rest as CI's runner (image `ubuntu24/20261129.29`, its software list): dash 0.5.12-6ubuntu5,
  coreutils 9.4-3ubuntu6.3 (`env`, `timeout`), findutils 4.9.0-5build1 (`xargs`), debianutils
  5.17build1 `which` (Ubuntu 24.04's; the list names none) — the pinned `ubuntu:24.04` has these.
  Git hooks by the host's git. A host's own `env`/`timeout` may be other (uutils): not a reference.
- `compare.mts` exits 1 where the base answers as the real tools and the PR not; its table goes in
  the PR. Families (`b39`, `nox`, `nest`, `dir`, `loop`): its header.
