#!/bin/bash
# mobile.release-build-target rule 3c: the release's pods use the React Native prebuilt tarballs,
# not a from-source build. usage: check-prebuilt-pods.sh <Podfile.lock>
#
# React Native 0.88 (Expo SDK 58) installs facade pods in prebuilt mode: the core pods come from
# build/rncore-facades/ and the third-party ones (fmt, glog, RCT-Folly, ...) from
# build/rndeps-facades/, so `fmt` is listed either way. Until PAD-512 the guard read "an fmt pod
# means from source", which is true on RN 0.81 and refuses every SDK 58 release.
set -euo pipefail
LOCK="${1:-}"
[ -f "$LOCK" ] || { echo "GUARD FAILED: no Podfile.lock at '$LOCK'" >&2; exit 1; }
grep -q "^  - React-Core-prebuilt " "$LOCK" || { echo "GUARD FAILED: React-Core-prebuilt missing" >&2; exit 1; }
grep -q '(from `build/rncore-facades/' "$LOCK" || { echo "GUARD FAILED: no React Native core facades (building React Native from source)" >&2; exit 1; }
grep -q '(from `build/rndeps-facades/' "$LOCK" || { echo "GUARD FAILED: no React Native dependency facades (fmt, glog, Folly from source)" >&2; exit 1; }
echo "prebuilt pods: React Native core and dependencies come from the prebuilt tarballs"
