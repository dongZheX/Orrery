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
  <string>0.1.0</string>
  <key>CFBundleVersion</key>
  <string>0.1.0</string>
  <key>LSApplicationCategoryType</key>
  <string>public.app-category.productivity</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSSupportsAutomaticGraphicsSwitching</key>
  <true/>
</dict>
</plist>
PLIST

# Ad-hoc sign so macOS treats Orrery.app cleanly & register with LaunchServices + Spotlight/Alfred
codesign --force --deep --sign - "$APP_BUNDLE" >/dev/null 2>&1 || true
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP_BUNDLE" >/dev/null 2>&1 || true
mdimport "$APP_BUNDLE" >/dev/null 2>&1 || true

echo "[build-standalone] Auto-pruning stale build artifacts..."
"$ROOT_DIR/scripts/clean-target.sh" "${1:-}"

echo "[build-standalone] Ready: $APP_BUNDLE"
