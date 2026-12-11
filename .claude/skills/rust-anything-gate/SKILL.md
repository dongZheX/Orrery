---
name: rust-anything-gate
description: Behavior-verified Rust engineering workflow adapted from erkamyaman/rust-anything. Enforce record -> replay -> anti-stub -> gate before claiming any subsystem is complete.
---

# Rust-Anything Behavioral Gate (`cr-gate`)

This repository adopts the `rust-anything` discipline for clean-room Rust parity and zero-regression delivery:

1. **Record Golden Traces (`cr-gate record`)**
   Serialize deterministic behavioral truth cases into `traces/*.jsonl` across all core subsystems (`cowork`, `office`, `storage`, `memory`, `skills`, `computer_use`, `browser`, `sync`).
   ```bash
   cargo run -p cr-gate -- record
   ```

2. **Replay Parity (`cr-gate replay`)**
   Execute 100% of Golden JSONL cases in `traces/*.jsonl` against the compiled Rust crates. Any behavioral drift fails immediately with exact case IDs.
   ```bash
   cargo run -p cr-gate -- replay
   ```

3. **Anti-Stub, Secret & Unsafe Audit (`cr-gate anti-stub`)**
   Scans `crates/`, `apps/desktop/src/`, and `apps/desktop/src-tauri/src/` and fails on:
   - `todo!()`, `unimplemented!()`, `panic!("not implemented")`, or `// TODO`, `// FIXME`, `// STUB`, `// PLACEHOLDER`
   - Hardcoded API credentials (`sk-ant-...`, `AIzaSy...`, etc.)
   - `unsafe` blocks outside the explicitly audited macOS FFI crate (`crates/computer_use/`)
   ```bash
   cargo run -p cr-gate -- anti-stub
   ```

4. **Master Sign-Off Gate (`cr-gate gate`)**
   Single-command release gate running:
   - `anti-stub`
   - `replay` (100% Golden JSONL parity)
   - `cargo clippy --workspace --all-targets -- -D warnings`
   - `cargo test --workspace --exclude claude-rust-desktop`
   - `pnpm build` (TypeScript strict check + Vite bundle)
   ```bash
   cargo run -p cr-gate -- gate
   ```

## Hard Rules
- Never declare a feature or refactor done until `cargo run -p cr-gate -- gate` prints `GATE RESULT: PASSED` with exit code `0`.
- When adding a new subsystem or fixing a regression, add a corresponding Golden trace case in `crates/gate/src/main.rs` and re-run `cr-gate record && cr-gate gate`.
- Keep all proprietary UI/UX parity strictly clean-room: observe behavior, record Golden traces, implement idiomatic Rust, and verify through `cr-gate`.
