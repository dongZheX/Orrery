# Claude-Rust Architecture

A lightweight, local-first, macOS-native Rust desktop client replicating Claude Desktop (Chat, Design, Co-work, Computer-Use, Artifacts/Whiteboard, Office Suite, Embedded Browser, Memory, Skills, and Nutstore/WebDAV session sync) with unified parity across **Anthropic Claude**, **OpenAI**, and **Google Gemini**.

## Why Tauri v2 + Modular Rust Workspace

Claude Desktop on macOS ships Electron (~360MB of `.asar` bundles + Linux VM image). By using **Tauri v2** (native macOS `WKWebView` + Rust workspace crates):
- Native macOS binary footprint and low idle memory.
- All stateful engines, LLM streaming, agent orchestration, Office file generation, WebDAV sync, and macOS Computer-Use live in clean, testable Rust crates.
- The frontend delivers a 1:1 Claude Desktop aesthetic and interactive right-side workbench (live HTML/React/SVG/Mermaid preview, interactive whiteboard, Word/Excel/PowerPoint live studio, and embedded browser).

## Workspace Layout

```text
claude-rust/
├── Cargo.toml
├── crates/
│   ├── core/          # Unified Agent Event Protocol (UAEP), shared domain models, settings
│   ├── providers/     # Unified Claude / OpenAI / Gemini streaming + tool calling + thinking + vision
│   ├── storage/       # Local SQLite (WAL + FTS5) sessions, messages, artifacts, CAS attachments
│   ├── sync/          # WebDAV (坚果云 / Nutstore) incremental session sync + conflict handling
│   ├── memory/        # Cross-session persistent Memory (SQLite FTS5 + tags + prompt injection)
│   ├── skills/        # SKILL.md parser, workspace & global skill registry, slash command routing
│   ├── cowork/        # Autonomous workspace agent (fs/patch/shell/checklist/HITL approval/artifacts)
│   ├── office/        # Native .docx / .xlsx / .pptx read, create, edit + structured live preview models
│   ├── browser/       # Embedded & CDP browser controller (navigate, inspect, click, type, screenshot)
│   └── computer_use/  # macOS native capture, AX/CGEventPostToPid non-conflicting input, dual-cursor state
└── apps/
    └── desktop/       # Tauri v2 shell + macOS floating virtual-cursor overlay + React/TS 1:1 UI
```

## Non-Conflicting Dual-Cursor Computer-Use on macOS

Unlike naive `CGEventPost(kCGHIDEventTap)` which hijacks the hardware pointer:
1. **Virtual Cursor Overlay**: A click-through, floating, borderless macOS overlay window renders the AI agent's dedicated cursor (terracotta pointer + smooth animated path + live action label) independent of the user's real mouse.
2. **Window/PID-Targeted Input**: Prefer `AXUIElement` actions and `CGEventPostToPid` targeted at the specific application PID so the user can continue using their own cursor in other windows without fighting over focus.
3. **Unified Cross-Model Action Loop**: Normalizes screenshots (Retina DPI scaling), coordinate grids, and click/type/scroll/key actions across Claude, OpenAI, and Gemini.
4. **Safety Guardrails**: Explicit permission confirmation, real-time action stream, and global emergency stop (`Cmd+Shift+Escape` / UI stop button).
