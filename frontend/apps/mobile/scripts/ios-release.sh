#!/bin/bash
# Build an iOS release for a NAMED target (PAD-351, `mobile.release-build-target`).
#
#   scripts/ios-release.sh <production|staging> <version> <build-number>
#
# prebuild → pods from the cached React Native prebuilt tarballs → archive →
# bundle check → export. The API URL comes from release-targets.json for the
# target, never from the calling shell: builds 12 and 14-22 went to TestFlight
# pointing at staging because the shell had exported EXPO_PUBLIC_API_URL.
# The export only happens if the archived bundle names that target and nothing
# else, and declares the open-spots capability (PAD-352).
#
# Upload afterwards with scripts/testflight-upload.sh <version> <build>. The machine-level
# traps (run it under Monitor, not detached; nothing else heavy at the same
# time; the RN prebuilt tarballs) are in the memory notes on TestFlight and on
# RN prebuilt artifacts.
#
# Env: RN_PREBUILT_PODS (required: a Pods directory holding ReactNativeCore-artifacts and
# ReactNativeDependencies-artifacts with the release tarballs of the react-native version in
# package.json; never under this app's ios/, which the prebuild cleans), RELEASE_OUT (default
# ~/levapp-ios-archives/<version>-build<build>, outside the worktree), DEVELOPER_DIR (which
# Xcode; Xcode 27 is refused until PAD-467, see check-xcode.sh), LEVAPP_ALLOW_XCODE_27=1 (build
# under Xcode 27 anyway; the app will crash at launch), LEVAPP_RELEASE_PREFLIGHT_ONLY=1 (stop
# with exit 0 once the checks before any change pass; rule 3c).
set -euo pipefail

TARGET="${1:-}"
VERSION="${2:-}"
BUILD="${3:-}"

MOBILE="$(cd "$(dirname "$0")/.." && pwd)"
REPO="$(cd "$MOBILE/../../.." && pwd)"
# Rule 3c: resolved from the caller's directory, before the cd below.
PODS_CACHE="${RN_PREBUILT_PODS:-}"
if [ -n "$PODS_CACHE" ] && [ -d "$PODS_CACHE" ]; then
  PODS_CACHE="$(cd "$PODS_CACHE" && pwd -P)"
fi
cd "$MOBILE"

if [ -z "$TARGET" ] || [ -z "$VERSION" ] || [ -z "$BUILD" ]; then
  echo "usage: scripts/ios-release.sh <$(node -p 'Object.keys(require("./release-targets.json")).join("|")')> <version> <build-number>" >&2
  exit 2
fi
API_URL="$(node -e 'const t = require("./release-targets.json"); const u = t[process.argv[1]]; if (!u) process.exit(1); console.log(u);' "$TARGET")" || {
  echo "unknown target \"$TARGET\"; release-targets.json knows: $(node -p 'Object.keys(require("./release-targets.json")).join(", ")')" >&2
  exit 2
}
export EXPO_PUBLIC_API_URL="$API_URL"
# auth.social-sign-in rule 7 / criterion 15 (PAD-618): the public build values live in one file; empty
# means no provider buttons. The id is public, not a secret. A value already in the environment wins.
export EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID="${EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID:-$(node -p 'require("./public-build-env.json").EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID || ""')}"

# Rule 3a: an Xcode 27 archive crashes at launch (PAD-467). Before anything is touched.
bash "$MOBILE/scripts/check-xcode.sh"
echo "== $(date -u +%H:%MZ) target $TARGET -> $EXPO_PUBLIC_API_URL, version $VERSION build $BUILD"

# Rule 3c: the prebuilt cache is named and complete, and outside the ios/ the prebuild cleans.
if [ -z "$PODS_CACHE" ]; then
  echo "RN_PREBUILT_PODS is not set: name the Pods directory that holds ReactNativeCore-artifacts and ReactNativeDependencies-artifacts" >&2
  exit 2
fi
case "$PODS_CACHE/" in
  "$MOBILE/ios/"*|"$(pwd -P)/ios/"*)
    echo "RN_PREBUILT_PODS=$PODS_CACHE is inside this app's ios/, which prebuild --clean deletes; use a cache outside this checkout" >&2
    exit 2
    ;;
esac
RN_VERSION="$(node -p 'require("./package.json").dependencies["react-native"]')"
case "$RN_VERSION" in
  [0-9]*.[0-9]*.[0-9]*) ;;
  *) echo "package.json pins react-native as \"$RN_VERSION\", not an exact version; the prebuilt tarballs need one" >&2; exit 2 ;;
esac
RN_CORE_TARBALL="$PODS_CACHE/ReactNativeCore-artifacts/reactnative-core-$RN_VERSION-release.tar.gz"
RN_DEPS_TARBALL="$PODS_CACHE/ReactNativeDependencies-artifacts/reactnative-dependencies-$RN_VERSION-release.tar.gz"
for tarball in "$RN_CORE_TARBALL" "$RN_DEPS_TARBALL"; do
  test -f "$tarball" || { echo "RN_PREBUILT_PODS: missing $tarball" >&2; exit 2; }
done

KEY=79ZZ536G63
ISS=2cb8a0f4-101b-4cf9-aefc-7ad083614427
KP="$HOME/.appstoreconnect/private_keys/AuthKey_$KEY.p8"
# Rule 3d: outside the worktree, which is removed after the release; testflight-upload.sh
# resolves the same default from the same two arguments.
OUT="${RELEASE_OUT:-$HOME/levapp-ios-archives/$VERSION-build$BUILD}"
ARCHIVE="$OUT/LevApp-$BUILD.xcarchive"
if [ "${LEVAPP_RELEASE_PREFLIGHT_ONLY:-}" = "1" ]; then
  echo "preflight ok: react-native $RN_VERSION from $PODS_CACHE; release-out $OUT"
  exit 0
fi
mkdir -p "$OUT"

# The version and build number are set for this build only. app.json is
# restored on exit, so a release never leaves a bump behind to be committed.
cp app.json "$OUT/app.json.before-$BUILD"
trap 'cp "$OUT/app.json.before-$BUILD" "$MOBILE/app.json"' EXIT
node -e '
const fs = require("fs");
const d = JSON.parse(fs.readFileSync("app.json", "utf8"));
d.expo.version = process.argv[1];
d.expo.ios.buildNumber = process.argv[2];
fs.writeFileSync("app.json", JSON.stringify(d, null, 2) + "\n");
' "$VERSION" "$BUILD"

echo "== $(date -u +%H:%MZ) prebuild"
npm run prebuild:ios
npm run verify:splash

echo "== $(date -u +%H:%MZ) pod install from cached prebuilt tarballs"
export RCT_USE_PREBUILT_RNCORE=1 RCT_USE_RN_DEP=1
export RCT_TESTONLY_RNCORE_TARBALL_PATH="$RN_CORE_TARBALL"
export RCT_USE_LOCAL_RN_DEP="$RN_DEPS_TARBALL"
(cd ios && pod install)
grep -q "React-Core-prebuilt" ios/Podfile.lock || { echo "GUARD FAILED: React-Core-prebuilt missing"; exit 1; }
if grep -q "^  - fmt (" ios/Podfile.lock; then echo "GUARD FAILED: fmt pod present (building RN from source)"; exit 1; fi

echo "== $(date -u +%H:%MZ) archive"
rm -rf "$ARCHIVE"
xcodebuild -workspace ios/LevApp.xcworkspace -scheme LevApp -configuration Release -destination 'generic/platform=iOS' -archivePath "$ARCHIVE" archive -quiet \
  -allowProvisioningUpdates -authenticationKeyPath "$KP" -authenticationKeyID "$KEY" -authenticationKeyIssuerID "$ISS"
APP="$ARCHIVE/Products/Applications/LevApp.app"
test -f "$APP/main.jsbundle" || { echo "ARCHIVE FAILED: no main.jsbundle"; exit 1; }
/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' -c 'Print :CFBundleVersion' "$APP/Info.plist"

echo "== $(date -u +%H:%MZ) bundle check"
node scripts/verify-release-bundle.mjs "$APP/main.jsbundle" "$TARGET"

echo "== $(date -u +%H:%MZ) export"
cat > "$OUT/ExportOptions.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>teamID</key><string>9K2J8D2ARR</string>
  <key>uploadSymbols</key><true/>
  <key>manageAppVersionAndBuildNumber</key><false/>
  <key>destination</key><string>export</string>
</dict>
</plist>
PLIST
EXPORT="$OUT/export-$BUILD"
rm -rf "$EXPORT"
xcodebuild -exportArchive -archivePath "$ARCHIVE" -exportOptionsPlist "$OUT/ExportOptions.plist" -exportPath "$EXPORT" \
  -allowProvisioningUpdates -authenticationKeyPath "$KP" -authenticationKeyID "$KEY" -authenticationKeyIssuerID "$ISS"
test -f "$EXPORT/LevApp.ipa" || { echo "EXPORT FAILED"; exit 1; }
# The upload script refuses an export without this marker.
printf '%s\n' "$TARGET" "$API_URL" "$VERSION" "$BUILD" > "$EXPORT/release-target.txt"
echo "== $(date -u +%H:%MZ) RELEASE READY: $EXPORT/LevApp.ipa ($TARGET, $API_URL)"
