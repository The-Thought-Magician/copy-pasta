#!/usr/bin/env bash
# Prints the path of a Go toolchain of the pinned version. Uses `go` from PATH when it is that version,
# else downloads the official tarball (checked against the hash below) into a cache folder.
# Set COPYPASTA_GO_DIR to choose the folder; the default is ~/.cache/copy-pasta/go.
set -euo pipefail

VERSION=1.27.5
SHA256_LINUX_AMD64=174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91

if command -v go >/dev/null 2>&1 && [ "$(go env GOVERSION)" = "go${VERSION}" ]; then
  command -v go
  exit 0
fi

root="${COPYPASTA_GO_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/copy-pasta/go}"
home="$root/go${VERSION}"
if [ ! -x "$home/go/bin/go" ]; then
  [ "$(uname -s)-$(uname -m)" = "Linux-x86_64" ] || { echo "no Go ${VERSION} found; install it from https://go.dev/dl/ (this script downloads only for Linux x86_64)" >&2; exit 1; }
  mkdir -p "$home"
  tarball="$home/go.tar.gz"
  curl -fsSL "https://go.dev/dl/go${VERSION}.linux-amd64.tar.gz" -o "$tarball"
  echo "${SHA256_LINUX_AMD64}  $tarball" | sha256sum -c - >&2
  tar -xzf "$tarball" -C "$home"
  rm -f "$tarball"
fi
echo "$home/go/bin/go"
