#!/usr/bin/env bash
# Run from the repository root after the frozen install and desktop build.
# No arguments checks the CI binaries. --gpui checks the prebuilt native preview.
# Two arguments select the release DEB and RPM, in that order.
set -euo pipefail
desktop=apps/desktop/src-tauri
preview=
if [[ $# == 1 && $1 == --gpui ]]; then
  preview="$PWD/apps/native/target/debug/lexdistill-native"
  test -x "$preview" || { echo "Build apps/native first." >&2; exit 1; }
elif (( $# )); then
  if (( $# != 2 )) || [[ $1 != *.deb || $2 != *.rpm || ! -f $1 || ! -f $2 ]]; then
    echo 'Expected exactly one Linux DEB and one RPM.' >&2
    exit 1
  fi
  tmp=$(mktemp -d)
  tmp=$(cd "$tmp" && pwd)
  trap 'rm -rf -- "$tmp"' EXIT
  mkdir "$tmp/deb" "$tmp/rpm"
  dpkg-deb --extract "$1" "$tmp/deb"
  cmake -E chdir "$tmp/rpm" cmake -E tar xf "$(realpath "$2")"
  for root in "$tmp/deb" "$tmp/rpm"; do
    binary="$root/usr/bin/lexdistill-desktop"
    if [[ ! -s "$binary" || ! -x "$binary" ]] ||
       [[ -n $(find "$root" \( -iname 'lexdistill-gateway*' -o -iname 'bun' -o -iname 'bunx' -o -iname 'pdf-runtime' \) -print -quit) ]]; then
      echo "Invalid '${root##*/}' payload. Expected a standalone Rust desktop." >&2
      exit 1
    fi
  done
fi

target=${CARGO_TARGET_DIR:-"$PWD/$desktop/target"}
mkdir -p "$target"
target=$(cd "$target" && pwd)
export LEXDISTILL_CODEX_TEST_SERVER="$target/test-peer/bin/codex-test-server"

# The peer is the version used by the published TurnForge native client.
# Neither a system codex installation nor an existing model login is needed.
cargo install --locked acp-client --version '=0.1.4' --debug \
  --root "$target/test-peer" --target-dir "$target/test-peer/build" \
  --features test-agent,codex --bin codex-test-server
test -x "$LEXDISTILL_CODEX_TEST_SERVER"

check_agent() {
  cargo test --locked -p lexdistill-agent --test native -- --ignored
}

if [[ -n "$preview" ]]; then
  LEXDISTILL_TEST_NATIVE_HOST="$preview" check_agent
elif (( $# )); then
  for root in "$tmp/deb" "$tmp/rpm"; do
    LEXDISTILL_TEST_NATIVE_HOST="$root/usr/bin/lexdistill-desktop" check_agent
  done
else
  unset LEXDISTILL_TEST_NATIVE_HOST
  check_agent
  cargo build --locked --manifest-path "$desktop/Cargo.toml" --bin lexdistill-desktop --target-dir "$target" --features tauri/custom-protocol
  LEXDISTILL_TEST_NATIVE_HOST="$target/debug/lexdistill-desktop" check_agent
fi
