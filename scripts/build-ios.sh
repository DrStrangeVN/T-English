#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

npm run build

if [ ! -d "ios" ]; then
  npx cap add ios
fi

npx cap sync ios

TARGET_PLIST="ios/App/App/Info.plist"
PLIST_BUDDY="/usr/libexec/PlistBuddy"
if [ -f "$TARGET_PLIST" ] && [ -x "$PLIST_BUDDY" ]; then
  merge_plist_string() {
    local key="$1"
    local val="$2"
    "$PLIST_BUDDY" -c "Set :${key} ${val}" "$TARGET_PLIST" 2>/dev/null || \
      "$PLIST_BUDDY" -c "Add :${key} string ${val}" "$TARGET_PLIST"
  }
  merge_plist_bool() {
    local key="$1"
    local val="$2"
    "$PLIST_BUDDY" -c "Set :${key} ${val}" "$TARGET_PLIST" 2>/dev/null || \
      "$PLIST_BUDDY" -c "Add :${key} bool ${val}" "$TARGET_PLIST"
  }

  merge_plist_string "CFBundleDisplayName" "T-English"
  merge_plist_string "CFBundleShortVersionString" "6.0.0"
  merge_plist_string "CFBundleVersion" "600"
  merge_plist_string "UIStatusBarStyle" "UIStatusBarStyleLightContent"
  merge_plist_bool "UIRequiresFullScreen" "true"
  merge_plist_string "NSMicrophoneUsageDescription" "T-English cần quyền Micro để thu âm Shadowing IPA và trò chuyện với Gia sư AI."
  merge_plist_string "NSSpeechRecognitionUsageDescription" "T-English sử dụng Speech Recognition để chấm điểm từng âm vị IPA theo thời gian thực."

  if ! "$PLIST_BUDDY" -c "Print :UIBackgroundModes" "$TARGET_PLIST" >/dev/null 2>&1; then
    "$PLIST_BUDDY" -c "Add :UIBackgroundModes array" "$TARGET_PLIST"
  fi
  if ! "$PLIST_BUDDY" -c "Print :UIBackgroundModes" "$TARGET_PLIST" 2>/dev/null | grep -q "audio"; then
    "$PLIST_BUDDY" -c "Add :UIBackgroundModes:0 string audio" "$TARGET_PLIST"
  fi
fi

echo "iOS Capacitor project synced at: $ROOT_DIR/ios"
echo "Open in Xcode to run on iPhone Simulator or physical iPhone: npx cap open ios"
