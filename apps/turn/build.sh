#!/usr/bin/env bash
# Builds apps/turn/dist/copypasta-turn.exe, the TURN server for Windows, from this folder alone.
# The Go version is pinned in toolchain.sh and the build flags below leave out paths and build ids,
# so the same source gives the same file. Nothing here needs administrator rights.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
go="$("$here/toolchain.sh")"
export GOTOOLCHAIN=local CGO_ENABLED=0 GOOS=windows GOARCH=amd64 GOFLAGS=-mod=readonly

mkdir -p "$here/dist"
cd "$here"
"$go" build -trimpath -buildvcs=false -ldflags='-s -w -buildid=' -o dist/copypasta-turn.exe .
sha256sum dist/copypasta-turn.exe
