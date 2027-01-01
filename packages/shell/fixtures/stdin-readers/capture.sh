#!/bin/sh
# Records linux.json: the answers of tests/stdin-readers.test.ts. GNU's in CI's userland (ubuntu
# 24.04: bash 5.2.21, coreutils 9.4, grep 3.11), git's on this host, each where the programs are
# the ones the test names. Re-capture is a reviewed act.
#   packages/shell/fixtures/stdin-readers/capture.sh
# Node: the one on this PATH, mounted read-only.
set -eu
root=$(git rev-parse --show-toplevel)
node=$(dirname "$(dirname "$(realpath "$(command -v node)")")")
test=packages/shell/tests/stdin-readers.test.ts
image=ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09
docker run --rm --network none -u "$(id -u):$(id -g)" \
  -v "$root:$root" -v "$node:$node:ro" -w "$root" \
  -e PATH="$node/bin:/usr/bin:/bin" -e HOME=/tmp -e RIFTY_CAPTURE_BASH=1 "$image" \
  node node_modules/vitest/vitest.mjs run "$test" || true
RIFTY_CAPTURE_BASH=1 node node_modules/vitest/vitest.mjs run "$test" -t 'as git' || true
pnpm exec biome format --write packages/shell/fixtures/stdin-readers/linux.json
