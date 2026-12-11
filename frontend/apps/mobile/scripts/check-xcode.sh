#!/bin/bash
# A release linked against the iOS 27 SDK must come from a project that adopts the
# UIScene lifecycle (`mobile.release-build-target` rule 3a).
#
#   scripts/check-xcode.sh                  before anything changes: the Xcode version only
#   scripts/check-xcode.sh --plist <file>   after the prebuild: the written Info.plist
#
# An app linked against the iOS 27 SDK (Xcode 27 and later) that has not adopted UIScene
# crashes at launch on iOS 27: UIKit traps in
# `_UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption` before any JS loads (found on
# 2026-09-29, under Expo SDK 54). Expo SDK 58's prebuild template adopts it (SceneDelegate,
# declared in Info.plist's UIApplicationSceneManifest). That manifest comes from the template,
# not from a config plugin, so nothing can read it before the prebuild has written ios/ (and
# `expo config --type introspect` only echoes an ios/ already on disk): the scene check runs on the
# prebuilt Info.plist, before pod install and the archive.
# Xcode 26.x passes both calls; an unreadable Xcode version is refused. Which Xcode archives a
# store build is the owner's choice: both work while the app adopts UIScene.
#
#   DEVELOPER_DIR=/Applications/Xcode_26.6.app/Contents/Developer scripts/ios-release.sh ...
#
# xcodebuild, xcrun and pod all honour DEVELOPER_DIR, so nothing else changes.
set -euo pipefail

PLIST=""
if [ "${1:-}" = "--plist" ]; then
  PLIST="${2:-}"
  [ -n "$PLIST" ] || { echo "usage: check-xcode.sh [--plist <Info.plist>]" >&2; exit 2; }
fi

VERSION_LINE="$(xcodebuild -version 2>/dev/null | head -1 || true)"
MAJOR="$(printf '%s\n' "$VERSION_LINE" | sed -n 's/^Xcode \([0-9][0-9]*\)\..*/\1/p')"

if [ -z "$MAJOR" ]; then
  echo "check-xcode: cannot read the Xcode version (got \"$VERSION_LINE\"); refusing." >&2
  echo "check-xcode: set DEVELOPER_DIR to an installed Xcode, or run xcode-select, and retry." >&2
  exit 3
fi

if [ "$MAJOR" -lt 27 ]; then
  echo "check-xcode: $VERSION_LINE ok"
  exit 0
fi

refuse() {
  echo "check-xcode: $VERSION_LINE links the iOS $MAJOR SDK, and $1 declares no UIScene delegate (UIApplicationSceneManifest / UISceneDelegateClassName): the app would crash at launch on iOS $MAJOR." >&2
  echo "check-xcode: adopt UIScene, or archive with Xcode 26.x: DEVELOPER_DIR=/Applications/Xcode_26.6.app/Contents/Developer scripts/ios-release.sh ..." >&2
  exit 3
}

if [ -n "$PLIST" ]; then
  # An XML plist (what prebuild writes): the manifest key and a scene delegate class inside it.
  [ -f "$PLIST" ] || refuse "$PLIST (missing)"
  grep -q '<key>UIApplicationSceneManifest</key>' "$PLIST" && grep -q '<key>UISceneDelegateClassName</key>' "$PLIST" \
    || refuse "$PLIST"
  echo "check-xcode: $VERSION_LINE ok ($PLIST adopts UIScene)"
  exit 0
fi

# Before the prebuild there is no Info.plist to read: the version is all this call can check.
echo "check-xcode: $VERSION_LINE (iOS $MAJOR SDK) ok so far; UIScene adoption is checked on the prebuilt Info.plist"
