# Shell probe 2027-01-02 — exec, a file that does not start, nohup, cd options, which

For `typed-exec-unstartable-ends-session`, `bash-words-for-unstartable-files`, `nohup-command`,
`which-options-and-names`, `missing-posix-builtins` (`cd -e`) and the sh `cd` rows of
`bash-line-differences`.

Reference (`oracle.txt`): the pinned `ubuntu:24.04@sha256:541f4bc68ba6…` of CI's recordings
(dash 0.5.12-6ubuntu5, debianutils 5.17build1, coreutils 9.4) with the host's GNU bash 5.3.9 mounted
over `/usr/bin/bash`; `/work` a tmpfs. `typed` = an interactive bash on a pty (`script`, `PS1='> '`).

```sh
docker run --rm --network none --tmpfs /work:exec -v /usr/bin/bash:/usr/bin/bash:ro -v "$PWD:/p:ro" \
  ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09 sh /p/real.sh /p/cases.sh
```

rifty (`rifty-bbd24cd9be.txt`, main bbd24cd9be): a bare `Shell` over `MemoryFsSync` with `tree.json`
at `/work`, each case's lines typed one by one into one shell (no node or sh executor: a `#!/bin/sh`
file reports `no Node executor configured`, not a finding). `TTY=1`: `Shell.run` with `isTTY` and
`terminalInput`, as the terminal passes them.

```sh
node_modules/.bin/tsx <this dir>/rifty.mts "$PWD" <this dir>/cases.json | tr '\r' '~'
TTY=1 node_modules/.bin/tsx <this dir>/rifty.mts "$PWD" <this dir>/cases-tty.json | tr '\r' '~'
```

In both outputs `~` is a CR, `2| ` starts a stderr line, `[n]` is the status of the probe's own line.
