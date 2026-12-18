#!/usr/bin/env bash
# Formatting, vet (for Linux and for Windows) and tests of the TURN server.
# Without Go it says so and stops quietly; set REQUIRE_GO=1 (CI does) to make that an error.
# It does not download Go: run apps/turn/toolchain.sh once for that, or install Go yourself.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
cache="${COPYPASTA_GO_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/copy-pasta/go}"
go=""
if command -v go >/dev/null 2>&1; then
  go="$(command -v go)"
else
  for candidate in "$cache"/go*/go/bin/go; do
    [ -x "$candidate" ] && go="$candidate"
  done
fi
if [ -z "$go" ]; then
  echo "Go is not installed; skipping the TURN server checks (run apps/turn/toolchain.sh to get it)."
  [ "${REQUIRE_GO:-}" = 1 ] && exit 1
  exit 0
fi

export GOTOOLCHAIN=local GOFLAGS=-mod=readonly
cd "$here"
unformatted="$("$(dirname "$go")/gofmt" -l .)"
if [ -n "$unformatted" ]; then
  echo "Run gofmt on: $unformatted" >&2
  exit 1
fi
"$go" vet ./...
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 "$go" vet ./...
"$go" test -count=1 ./...
