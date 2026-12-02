# Sourced by ios-release.sh (and its test). auth.social-sign-in criterion 15 (PAD-618).
# Exports EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID from $MOBILE/public-build-env.json, whatever the calling
# shell holds; empty means no provider buttons. The id is public, not a secret. Assign, check, then
# export: an `export X="$(...)"` would hide a failing node.
_google_ios_client_id="$(cd "$MOBILE" && node -p 'const v = require("./public-build-env.json").EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID; typeof v === "string" ? v.trim() : ""')" || {
  echo "cannot read $MOBILE/public-build-env.json" >&2
  return 1
}
export EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID="$_google_ios_client_id"
unset _google_ios_client_id
