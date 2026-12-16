#!/usr/bin/env bash
# Build standalone Orrery macOS app, install /Applications/Orrery.app for Alfred/Spotlight,
# and automatically prune stale Cargo build artifacts.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:$PATH"

echo "[build-standalone] Building frontend..."
(cd "$ROOT_DIR/apps/desktop" && pnpm build)

echo "[build-standalone] Building standalone Rust desktop binary..."
(cd "$ROOT_DIR" && cargo build -p claude-rust-desktop --features tauri/custom-protocol)

APP_BUNDLE="/Applications/Orrery.app"
BIN_SRC="$ROOT_DIR/target/debug/claude-rust-desktop"
ICON_SRC="$ROOT_DIR/apps/desktop/src-tauri/icons/icon.icns"

echo "[build-standalone] Packaging $APP_BUNDLE..."
mkdir -p "$APP_BUNDLE/Contents/MacOS" "$APP_BUNDLE/Contents/Resources"
# Remove existing binary (and any stale tauri-bundle binary name) before copying so Apple Silicon
# AMFI/vnode code-signing cache is never corrupted by in-place truncation of an already-mapped Mach-O binary.
rm -f "$APP_BUNDLE/Contents/MacOS/Orrery" "$APP_BUNDLE/Contents/MacOS/claude-rust-desktop"
cp -f "$BIN_SRC" "$APP_BUNDLE/Contents/MacOS/Orrery"
chmod +x "$APP_BUNDLE/Contents/MacOS/Orrery"
if [[ -f "$ICON_SRC" ]]; then
  cp -f "$ICON_SRC" "$APP_BUNDLE/Contents/Resources/icon.icns"
fi
AVATARS_SRC="$ROOT_DIR/apps/desktop/src-tauri/resources/avatars"
if [[ -d "$AVATARS_SRC" ]]; then
  rm -rf "$APP_BUNDLE/Contents/Resources/avatars"
  cp -R "$AVATARS_SRC" "$APP_BUNDLE/Contents/Resources/avatars"
fi

cat <<'PLIST' > "$APP_BUNDLE/Contents/Info.plist"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleDisplayName</key>
  <string>Orrery</string>
  <key>CFBundleExecutable</key>
  <string>Orrery</string>
  <key>CFBundleIconFile</key>
  <string>icon.icns</string>
  <key>CFBundleIdentifier</key>
  <string>com.orrery.desktop</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>Orrery</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>0.3.0</string>
  <key>CFBundleVersion</key>
  <string>0.3.0</string>
  <key>LSApplicationCategoryType</key>
  <string>public.app-category.productivity</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSSupportsAutomaticGraphicsSwitching</key>
  <true/>
  <key>NSMicrophoneUsageDescription</key>
  <string>Orrery 需要访问麦克风以支持语音对话与 Freefall 语音屏控指令。</string>
  <key>NSSpeechRecognitionUsageDescription</key>
  <string>Orrery 需要使用 macOS 语音识别将您的语音指令实时转为文字。</string>
  <key>NSAppleEventsUsageDescription</key>
  <string>Orrery 仅在您发起桌面操控任务时使用系统事件辅助激活目标窗口。</string>
</dict>
</plist>
PLIST

# Sign cleanly: prefer explicit ORRERY_SIGN_IDENTITY, then persistent local "Orrery Local Dev" cert
# (keeps macOS Screen Recording / Accessibility TCC grants across rebuilds!), else ad-hoc "-".
SIGN_ID="${ORRERY_SIGN_IDENTITY:-}"
if [[ -z "$SIGN_ID" ]]; then
  if security find-identity -v -p codesigning 2>/dev/null | grep -Fq '"Orrery Local Dev"'; then
    SIGN_ID="Orrery Local Dev"
  else
    SIGN_ID="-"
  fi
fi
echo "[build-standalone] Signing $APP_BUNDLE with identity: $SIGN_ID"
if ! codesign --force --deep --sign "$SIGN_ID" "$APP_BUNDLE"; then
  if [[ "$SIGN_ID" != "-" ]]; then
    echo "[build-standalone] WARNING: Signing with '$SIGN_ID' failed; falling back to ad-hoc (-)." >&2
    SIGN_ID="-"
    codesign --force --deep --sign - "$APP_BUNDLE" || true
  fi
fi
if [[ "$SIGN_ID" == "-" ]]; then
  echo "[build-standalone] WARNING: Signed with ad-hoc (-). Its CDHash changes on every build, so existing macOS Accessibility/Screen Recording toggles may stop matching!" >&2
  echo "[build-standalone]   Tip: Run ./scripts/setup-dev-cert.sh once to create a persistent 'Orrery Local Dev' cert." >&2
fi
if [[ -d "$ROOT_DIR/target/release/bundle/macos/Orrery.app" ]]; then
  echo "[build-standalone] NOTE: Duplicate bundle found at $ROOT_DIR/target/release/bundle/macos/Orrery.app (same bundle ID com.orrery.desktop); remove it if macOS Privacy Settings picks the wrong copy." >&2
fi
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP_BUNDLE" >/dev/null 2>&1 || true
mdimport "$APP_BUNDLE" >/dev/null 2>&1 || true

echo "[build-standalone] Auto-pruning stale build artifacts..."
"$ROOT_DIR/scripts/clean-target.sh" "${1:-}"

echo "[build-standalone] Ready: $APP_BUNDLE"
