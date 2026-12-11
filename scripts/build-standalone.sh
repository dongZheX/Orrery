#!/usr/bin/env bash
# Build standalone Orrery desktop app and automatically prune stale Cargo build artifacts.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:$PATH"

echo "[build-standalone] Building frontend..."
(cd "$ROOT_DIR/apps/desktop" && pnpm build)

echo "[build-standalone] Building standalone Rust desktop binary..."
(cd "$ROOT_DIR" && cargo build -p claude-rust-desktop --features tauri/custom-protocol)

echo "[build-standalone] Auto-pruning stale build artifacts..."
"$ROOT_DIR/scripts/clean-target.sh" "${1:-}"

echo "[build-standalone] Ready: $ROOT_DIR/target/debug/claude-rust-desktop"
