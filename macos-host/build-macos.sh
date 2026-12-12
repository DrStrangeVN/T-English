#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_NAME="T-English"
DIST_MACOS="$ROOT_DIR/dist-macos"
APP_BUNDLE="$DIST_MACOS/$APP_NAME.app"

if [ ! -d "$ROOT_DIR/dist" ]; then
  echo "Building Vite production bundle first..."
  (cd "$ROOT_DIR" && npm run build)
fi

rm -rf "$APP_BUNDLE"
mkdir -p "$APP_BUNDLE/Contents/MacOS"
mkdir -p "$APP_BUNDLE/Contents/Resources/web"

if [ ! -f "$ROOT_DIR/macos-host/AppIcon.icns" ] && command -v python3 >/dev/null 2>&1; then
  python3 "$ROOT_DIR/macos-host/generate-icons.py"
fi

if [ -f "$ROOT_DIR/macos-host/AppIcon.icns" ]; then
  cp "$ROOT_DIR/macos-host/AppIcon.icns" "$APP_BUNDLE/Contents/Resources/AppIcon.icns"
fi
if [ -f "$ROOT_DIR/macos-host/MenuBarTemplate.png" ]; then
  cp "$ROOT_DIR/macos-host/MenuBarTemplate.png" "$APP_BUNDLE/Contents/Resources/MenuBarTemplate.png"
fi
if [ -f "$ROOT_DIR/macos-host/MenuBarTemplate@2x.png" ]; then
  cp "$ROOT_DIR/macos-host/MenuBarTemplate@2x.png" "$APP_BUNDLE/Contents/Resources/MenuBarTemplate@2x.png"
fi

cp "$ROOT_DIR/macos-host/Info.plist" "$APP_BUNDLE/Contents/Info.plist"
cp -R "$ROOT_DIR/dist/"* "$APP_BUNDLE/Contents/Resources/web/"
if [ -d "$ROOT_DIR/mcp-server" ]; then
  mkdir -p "$APP_BUNDLE/Contents/Resources/mcp-server"
  cp "$ROOT_DIR/mcp-server/"*.mjs "$APP_BUNDLE/Contents/Resources/mcp-server/"
fi

clang++ \
  -std=c++17 \
  -ObjC++ \
  -fobjc-arc \
  -O2 \
  -framework Cocoa \
  -framework WebKit \
  -framework Speech \
  -framework AVFoundation \
  "$ROOT_DIR/macos-host/TEnglishApp.mm" \
  -o "$APP_BUNDLE/Contents/MacOS/$APP_NAME"

codesign --force --deep --sign - "$APP_BUNDLE"
codesign --verify --deep --strict "$APP_BUNDLE"
echo "Built macOS app bundle at: $APP_BUNDLE"

install_bundle() (
  source="$1" destination="$2/T-English.app"
  stage="$(mktemp -d "$2/.tenglish-install.XXXXXXXX")"
  # Keep the old bundle on the same volume until the verified copy is in place.
  trap 'if [[ -d "$stage/previous.app" && ! -e "$destination" ]]; then
          mv "$stage/previous.app" "$destination" || exit 1
        fi
        rm -rf "$stage"' EXIT
  ditto "$source" "$stage/new.app"
  codesign --verify --deep --strict "$stage/new.app"
  if [[ -e "$destination" ]]; then
    mv "$destination" "$stage/previous.app"
  fi
  mv "$stage/new.app" "$destination"
)

INSTALL_DIR="/Applications"
if [ ! -w "$INSTALL_DIR" ]; then
  INSTALL_DIR="$HOME/Applications"
  mkdir -p "$INSTALL_DIR"
fi
install_bundle "$APP_BUNDLE" "$INSTALL_DIR"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [ -x "$LSREGISTER" ]; then
  "$LSREGISTER" -f -r "$INSTALL_DIR/$APP_NAME.app" >/dev/null 2>&1 || true
fi
echo "Installed to: $INSTALL_DIR/$APP_NAME.app"
