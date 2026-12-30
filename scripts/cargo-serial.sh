#!/usr/bin/env bash
# Optional Linux entry point for memory-constrained development sessions.
# Example: bash scripts/cargo-serial.sh test --locked --manifest-path apps/native/Cargo.toml --features ui-tests
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
mkdir -p "$root/target"
# Cargo's own locks don't coordinate our three different target directories.
exec 9>>"$root/target/.lexdistill-cargo.lock"
if ! flock --nonblock 9; then
  echo "无法取得 LexDistill 构建锁。请检查 flock 和其他串行构建任务。" >&2
  exit 75
fi

# Keep the lock in this process only. Child processes must not retain it.
CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 cargo "$@" 9>&-
