// Expo reads app.json first and hands it here as `config`. auth.social-sign-in criterion 15 (PAD-618):
// the Sign in with Apple entitlement and capability follow the Google iOS client id in
// public-build-env.json. With no id the build carries neither: the capability may not exist on the
// App ID yet, and an entitlement without it breaks the release build. The native module stays linked,
// and Expo applies expo-apple-authentication's own plugin whenever it is linked, so with no id the
// gate plugin removes the entitlement it writes.
const buildEnv = require("./public-build-env.json");

function withAppleSignInWhenConfigured(config, env = buildEnv) {
  const id = typeof env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID === "string" ? env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID.trim() : "";
  const plugins = config.plugins ?? [];
  if (!id) return { ...config, plugins: [...plugins, "./plugins/with-apple-sign-in-gate"] };
  return {
    ...config,
    ios: { ...config.ios, usesAppleSignIn: true },
    plugins: [...plugins, "expo-apple-authentication"],
  };
}

module.exports = ({ config }) => withAppleSignInWhenConfigured(config);
module.exports.withAppleSignInWhenConfigured = withAppleSignInWhenConfigured;
