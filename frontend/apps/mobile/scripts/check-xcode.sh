#!/bin/bash
# A release linked against the iOS 27 SDK must come from a project that adopts the
# UIScene lifecycle (`mobile.release-build-target` rule 3a).
#
#   scripts/check-xcode.sh                  before anything changes: reads the app's resolved
#                                           config (expo config --type introspect)
#   scripts/check-xcode.sh --plist <file>   after the prebuild: reads the written Info.plist
#
# An app linked against the iOS 27 SDK (Xcode 27 and later) that has not adopted UIScene
# crashes at launch on iOS 27: UIKit traps in
# `_UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption` before any JS loads (found on
# 2026-09-29, under Expo SDK 54). SDK 58's template adopts it (SceneDelegate, declared in
# Info.plist's UIApplicationSceneManifest). Xcode 26.x passes without reading anything; under 27
# or later the Info.plist must declare a scene delegate. An unreadable Xcode version is refused.
# Which Xcode archives a store build is the owner's choice: both work while the app adopts UIScene.
#
#   DEVELOPER_DIR=/Applications/Xcode_26.6.app/Contents/Developer scripts/ios-release.sh ...
#
# xcodebuild, xcrun and pod all honour DEVELOPER_DIR, so nothing else changes.
set -euo pipefail

MOBILE="$(cd "$(dirname "$0")/.." && pwd)"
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

CONFIG="$(cd "$MOBILE" && npx --no-install expo config --type introspect --json 2>/dev/null)" \
  || { echo "check-xcode: cannot resolve the app's config (expo config --type introspect); refusing." >&2; exit 3; }
printf '%s' "$CONFIG" | node -e '
let s = "";
process.stdin.on("data", (d) => (s += d)).on("end", () => {
  const roles = JSON.parse(s).ios?.infoPlist?.UIApplicationSceneManifest?.UISceneConfigurations ?? {};
  const ok = Object.values(roles).some((list) => Array.isArray(list) && list.some((c) => c?.UISceneDelegateClassName));
  process.exit(ok ? 0 : 1);
});' || refuse "the app's resolved Info.plist"
echo "check-xcode: $VERSION_LINE ok (the app adopts UIScene)"
