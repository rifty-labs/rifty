#!/bin/bash
# Records the live answers of a test anew, in the container of ./Dockerfile:
#   tests/integration/live-tools/record.sh tests/integration/<name>.parity.test.ts [vitest's arguments]
# The checkout is mounted at its own path (its node_modules are used), without a network. What the
# container started ends with it, a stopped process too.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
image="rifty-live-tools:$(cat "$here/Dockerfile" "$here/SHA256SUMS" | sha256sum | cut -c1-12)"
docker image inspect "$image" >/dev/null 2>&1 || docker build -t "$image" "$here"
docker run --rm --init --network none --ulimit core=0 --user "$(id -u):$(id -g)" \
  -e HOME=/work -e TMPDIR=/work -e RECORD_LIVE=live -v "$root:$root" -w "$root" "$image" \
  node_modules/.bin/vitest run "$@"
# As the repository keeps its files.
"$root/node_modules/.bin/biome" format --write "$root/tests/integration/fixtures" >/dev/null
