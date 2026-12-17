---
about: "Store archives: Xcode 26.6 by DEVELOPER_DIR beside default 27.2; since Expo SDK 58 Xcode 27 passes too, the guard checks UIScene adoption"
permanence: changing
verified: "2026-12-09 (observed)"
origin:
  - session:1f2b6f85-3591-4547-8797-325a278a29e9
  - session:dad31f77-deac-4102-9318-2a87ba7a999a
need:
  - frontend/apps/mobile/scripts/check-xcode.sh
  - frontend/apps/mobile/scripts/ios-release.sh
---

# Store archives on a Mac with two Xcodes

An archive built with the iOS 27 SDK traps at launch on iOS 27 unless the app adopts UIScene (see
`now/ios-27-sdk-required-from-april-2027.md`). Up to Expo SDK 54 the app did not, and `check-xcode.sh` refused Xcode 27.
Since Expo SDK 58 (PAD-512) the app adopts it (SceneDelegate, `UIApplicationSceneManifest`), and the guard checks that
instead: Xcode 26.x always passes; under Xcode 27 or later `ios-release.sh` checks the prebuilt `ios/LevApp/Info.plist`
for a scene delegate before `pod install`. The manifest comes from Expo's prebuild template, not a config plugin, so it
cannot be checked before the prebuild: `expo config --type introspect` only echoes an `ios/` already on disk (null on a
clean checkout; CI caught this on PAD-512). Which Xcode builds a store release is the owner's choice. To use Xcode 26 on a Mac whose default is 27,
point the release run at it with the variable, never with `xcode-select`:

```
DEVELOPER_DIR=/Applications/Xcode_26.6.app/Contents/Developer \
RN_PREBUILT_PODS=$HOME/levapp-archives/rn-prebuilt-<rn version>/Pods \
scripts/ios-release.sh production <version> <build>
```

The prebuilt cache for React Native 0.88.2 is at `~/levapp-archives/rn-prebuilt-0.88.2/Pods` on the release Mac: the
core and dependencies tarballs, release and debug, from Maven Central (`react-native-artifacts-<rn>-reactnative-{core,dependencies}-{release,debug}.tar.gz`,
renamed to `reactnative-{core,dependencies}-<rn>-<config>.tar.gz`, SHA-1 checked). The preflight
(`LEVAPP_RELEASE_PREFLIGHT_ONLY=1`) passes against it under both Xcode 26.6 and 27.2 (2026-12-09). No SDK 58 archive has run yet.

Under Expo SDK 54 (React Native 0.81.5): proven twice (1.3.4 build 37 on 2026-11-18, 1.3.5 build 38 on 2026-11-20): from a detached worktree at the release commit, no
Xcode account signed in (`-allowProvisioningUpdates` with the App Store Connect key), archive plus export in about 3 minutes,
`testflight-upload.sh <version> <build>` and Apple's VALID in about 3 more. Run the archive under a shared heavy slot: it
takes every core.

A copied Xcode (not from the App Store) works if `codesign --verify --deep --strict` and `spctl` accept it and
`-runFirstLaunch` has run; the runtime it needs is iOS 26.5.

Filing: store archives run under Xcode 26.6 by DEVELOPER_DIR beside a default Xcode 27 → code/mobile/store-archives-on-xcode-26-beside-27.md (origin: session:1f2b6f85-3591-4547-8797-325a278a29e9)
Filing: since Expo SDK 58 the Xcode guard checks UIScene adoption and allows Xcode 27; RN 0.88.2 prebuilt cache location → code/mobile/store-archives-on-xcode-26-beside-27.md (origin: session:dad31f77-deac-4102-9318-2a87ba7a999a)
