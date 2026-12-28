#!/usr/bin/env bash
# Run from the repository root after the frozen install and desktop build.
# No arguments: CI binaries. Two arguments: release DEB and RPM, in that order.
set -euo pipefail
unset LEXDISTILL_LUNA_PROBE LEXDISTILL_LIVE_NEWS LEXDISTILL_TEST_PDF_RUNTIME
desktop=apps/desktop/src-tauri
if (( $# )); then
  if (( $# != 2 )) || [[ $1 != *.deb || $2 != *.rpm || ! -f $1 || ! -f $2 ]]; then
    echo 'Expected exactly one Linux DEB and one RPM.' >&2
    exit 1
  fi
  tmp=$(mktemp -d)
  tmp=$(cd "$tmp" && pwd)
  trap 'rm -rf -- "$tmp"' EXIT
  mkdir "$tmp/deb" "$tmp/rpm"
  dpkg-deb --extract "$1" "$tmp/deb"
  bsdtar -xf "$2" -C "$tmp/rpm"
  for root in "$tmp/deb" "$tmp/rpm"; do
    for file in usr/bin/lexdistill-desktop usr/bin/lexdistill-gateway usr/lib/LexDistill/pdf-runtime/manifest.json; do
      if [[ ! -s "$root/$file" || ( $file == usr/bin/* && ! -x "$root/$file" ) ]]; then
        echo "Invalid ${root##*/} payload: $file" >&2
        exit 1
      fi
    done
  done
else
  export LEXDISTILL_TEST_GATEWAY="$PWD/$desktop/binaries/lexdistill-gateway-$(rustc -vV | awk '/^host:/{print $2}')"
  test -x "$LEXDISTILL_TEST_GATEWAY"
fi

target=${CARGO_TARGET_DIR:-"$PWD/$desktop/target"}
mkdir -p "$target"
target=$(cd "$target" && pwd)
export LEXDISTILL_CODEX_TEST_SERVER="$target/test-peer/bin/codex-test-server"
export LEXDISTILL_ACP_TEST_AGENT="$target/test-peer/bin/acp-test-agent"

# The peer is the version used by the published TurnForge native client.
# Neither a system codex installation nor an existing model login is needed.
cargo install --locked acp-client --version '=0.1.4' --debug \
  --root "$target/test-peer" --target-dir "$target/test-peer/build" \
  --features test-agent,codex --bin codex-test-server --bin acp-test-agent
test -x "$LEXDISTILL_CODEX_TEST_SERVER"
test -x "$LEXDISTILL_ACP_TEST_AGENT"

check_agent() {
  bun test --timeout 25000 \
    apps/gateway/src/__tests__/turnforge-native.integration.test.ts \
    apps/gateway/src/__tests__/desktop-agent-flow.integration.test.ts \
    apps/gateway/src/__tests__/desktop-agent-plugins.integration.test.ts \
    apps/gateway/src/__tests__/desktop-agent-chapter.integration.test.ts \
    apps/gateway/src/__tests__/desktop-agent-images.integration.test.ts \
    apps/gateway/src/__tests__/desktop-agent-tasks.integration.test.ts \
    apps/gateway/src/__tests__/desktop-agent-provider.integration.test.ts
  cargo test --locked --manifest-path "$desktop/Cargo.toml" --target-dir "$target" -- --ignored "$@"
}

if (( $# )); then
  for root in "$tmp/deb" "$tmp/rpm"; do
    echo "Testing packaged Agent (${root##*/})"
    export LEXDISTILL_TEST_NATIVE_HOST="$root/usr/bin/lexdistill-desktop"
    export LEXDISTILL_TEST_GATEWAY="$root/usr/bin/lexdistill-gateway"
    export LEXDISTILL_TEST_PDF_RUNTIME="$root/usr/lib/LexDistill/pdf-runtime"
    LEXDISTILL_SMOKE_DEB_ROOT="$root" bun run smoke:sidecar
    check_agent compiled_native_agent
  done
else
  cargo test --locked -p lexdistill-agent --test native -- --ignored
  cargo build --locked --manifest-path "$desktop/Cargo.toml" --bin lexdistill-desktop --target-dir "$target"
  export LEXDISTILL_TEST_NATIVE_HOST="$target/debug/lexdistill-desktop"
  test -x "$LEXDISTILL_TEST_NATIVE_HOST"
  check_agent
fi
