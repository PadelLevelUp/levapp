// Expo reads app.json first and hands it here as `config`. auth.social-sign-in criterion 15 (PAD-618):
// the Sign in with Apple entitlement and capability follow the Google iOS client id in
// public-build-env.json. With no id the build carries neither: the capability may not exist on the
// App ID yet, and an entitlement without it breaks the release build. The native module stays linked.
const buildEnv = require("./public-build-env.json");

function withAppleSignInWhenConfigured(config, env = buildEnv) {
  const id = typeof env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID === "string" ? env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID.trim() : "";
  if (!id) return config;
  return {
    ...config,
    ios: { ...config.ios, usesAppleSignIn: true },
    plugins: [...(config.plugins ?? []), "expo-apple-authentication"],
  };
}

module.exports = ({ config }) => withAppleSignInWhenConfigured(config);
module.exports.withAppleSignInWhenConfigured = withAppleSignInWhenConfigured;
