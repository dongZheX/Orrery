#!/usr/bin/env bash
# Prune stale Rust/Cargo intermediate build artifacts without breaking the running desktop binary.
# Usage:
#   ./scripts/clean-target.sh              # Keep newest build cache per crate, prune old build hashes & incremental bloat
#   ./scripts/clean-target.sh --aggressive # Keep only the runnable desktop binary (target/debug/claude-rust-desktop), wipe all intermediate caches
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
TARGET_DIR="$ROOT_DIR/target"

if [[ ! -d "$TARGET_DIR" ]]; then
  echo "No target directory found at $TARGET_DIR"
  exit 0
fi

before_size="$(du -sh "$TARGET_DIR" | awk '{print $1}')"
echo "[clean-target] Before: $before_size ($TARGET_DIR)"

MODE="prune"
if [[ "${1:-}" == "--aggressive" ]]; then
  MODE="aggressive"
fi

if [[ "$MODE" == "aggressive" ]]; then
  # Keep the compiled runnable binaries (claude-rust-desktop, cr-gate) intact,
  # and remove all bulky intermediate build/deps/incremental/staticlib caches.
  for profile in debug release; do
    pdir="$TARGET_DIR/$profile"
    [[ -d "$pdir" ]] || continue
    rm -rf \
      "$pdir/build" \
      "$pdir/deps" \
      "$pdir/incremental" \
      "$pdir/.fingerprint" \
      "$pdir/examples" \
      "$pdir"/lib*.a \
      "$pdir"/lib*.rlib \
      "$pdir"/lib*.dylib \
      "$pdir"/*.d
  done
  rm -rf "$TARGET_DIR/tmp"
else
  # Prune mode: keep the single newest hash dir per crate inside target/*/build/<crate>/
  # and drop stale incremental compilation caches & loose unpacked .rcgu.o files.
  for profile in debug release; do
    pdir="$TARGET_DIR/$profile"
    [[ -d "$pdir" ]] || continue

    # 1. Remove stale incremental cache (Cargo recreates only what's needed on next build)
    if [[ -d "$pdir/incremental" ]]; then
      rm -rf "$pdir/incremental"
    fi

    # 2. For nested Cargo build-dir layout (target/debug/build/<crate>/<hash>/),
    #    keep only the single newest hash directory per crate.
    if [[ -d "$pdir/build" ]]; then
      for crate_dir in "$pdir/build"/*; do
        [[ -d "$crate_dir" ]] || continue
        # Check whether children are hash directories (not direct out/fingerprint)
        if [[ ! -d "$crate_dir/out" && ! -d "$crate_dir/fingerprint" ]]; then
          hashes=()
          while IFS= read -r h; do
            [[ -n "$h" ]] && hashes+=("$h")
          done < <(ls -1t "$crate_dir" 2>/dev/null || true)
          if (( ${#hashes[@]} > 1 )); then
            for ((i = 1; i < ${#hashes[@]}; i++)); do
              rm -rf "$crate_dir/${hashes[$i]}"
            done
          fi
        fi
      done
    fi

    # 3. Clean stale loose .rcgu.o object files older than 10 minutes
    if [[ -d "$pdir/build" ]]; then
      find "$pdir/build" -type f -name '*.rcgu.o' -mmin +10 -delete 2>/dev/null || true
    fi
  done
fi

after_size="$(du -sh "$TARGET_DIR" | awk '{print $1}')"
echo "[clean-target] After ($MODE): $after_size"
