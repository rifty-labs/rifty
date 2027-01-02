#!/bin/sh
# Records the real tools' answers to the sweep's rows (cases.mts) as <out dir>/real-{child,npm,hook}.json.
# child and npm rows: GNU bash 5.3.9 (ADR-0093) as /usr/bin/bash, this PATH's node 24.16.0 and its
# npm 11.21.3, the rest as CI's runner (image ubuntu24/20261129.29): dash 0.5.12-6ubuntu5, coreutils
# 9.4-3ubuntu6.3, findutils 4.9.0-5build1, debianutils 5.17build1 — the pinned ubuntu:24.04's.
# hook rows: this host's git (the image has none). No network.
#   packages/shell/fixtures/path-search-sweep/capture.sh /path/to/bash-5.3.9 <out dir>
# The bash binary needs glibc <= 2.39.
set -eu
bash53=$(realpath "${1:?usage: $0 /path/to/bash-5.3.9 <out dir>}")
out=$(realpath "${2:?usage: $0 /path/to/bash-5.3.9 <out dir>}")
[ "$("$bash53" -c 'echo "$BASH_VERSION"')" = '5.3.9(1)-release' ] || {
  echo "$bash53 is not GNU bash 5.3.9" >&2
  exit 1
}
here=$(cd "$(dirname "$0")" && pwd)
node=$(dirname "$(dirname "$(realpath "$(command -v node)")")")
image=ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09
docker run --rm --network none -u "$(id -u):$(id -g)" \
  -v "$here:$here:ro" -v "$out:$out" -v "$node:$node:ro" -v "$bash53:/usr/bin/bash:ro" -w "$here" \
  -e PATH="$node/bin:/usr/bin:/bin" -e HOME=/tmp -e TMPDIR=/tmp "$image" \
  sh -c "node real.mts '$out/real-child.json' child && node real.mts '$out/real-npm.json' npm"
cd "$here"
GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 node real.mts "$out/real-hook.json" hook
