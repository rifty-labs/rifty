#!/bin/sh
# Records bash-path-interpreter-5.3.9.json: the host rows of tests/bash-path-interpreter.test.ts,
# answered by GNU bash 5.3.9 on CI's userland (ubuntu 24.04 as runner image ubuntu24/20261129.29:
# dash 0.5.12-6ubuntu5, coreutils 9.4-3ubuntu6.3, findutils 4.9.0-5build1, debianutils 5.17build1).
# The versions are the fixture's `#versions`.
# Re-capture is a reviewed act.
#   packages/shell/fixtures/bash/capture-bash-path-interpreter.sh /path/to/bash-5.3.9
# The binary runs in the container as its /usr/bin/bash (/bin/bash); it needs glibc <= 2.39.
# Node: the one on this PATH, mounted read-only.
set -eu
bash53=$(realpath "${1:?usage: $0 /path/to/bash-5.3.9}")
[ "$("$bash53" -c 'echo "$BASH_VERSION"')" = '5.3.9(1)-release' ] || {
  echo "$bash53 is not GNU bash 5.3.9" >&2
  exit 1
}
root=$(git rev-parse --show-toplevel)
node=$(dirname "$(dirname "$(realpath "$(command -v node)")")")
image=ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09
docker run --rm --network none -u "$(id -u):$(id -g)" \
  -v "$root:$root" -v "$node:$node:ro" -v "$bash53:/usr/bin/bash:ro" -w "$root" \
  -e PATH="$node/bin:/usr/bin:/bin" -e HOME=/tmp -e RIFTY_CAPTURE_BASH=1 "$image" \
  node node_modules/vitest/vitest.mjs run packages/shell/tests/bash-path-interpreter.test.ts
