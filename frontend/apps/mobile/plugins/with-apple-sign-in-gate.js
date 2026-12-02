/**
 * Expo config plugin (PAD-618, auth.social-sign-in criterion 15): expo-apple-authentication is a
 * "versioned legacy plugin" that Expo applies on its own whenever the module is linked, and it writes
 * `com.apple.developer.applesignin` into the entitlements. Until the owner enables the capability on
 * the App ID that entitlement breaks the release build, so with no Google iOS client id (the switch
 * that also hides the buttons) this plugin takes the key out again. app.config.js adds it only then.
 */
const { withEntitlementsPlist } = require("expo/config-plugins");

const KEY = "com.apple.developer.applesignin";

module.exports = function withAppleSignInGate(config) {
  return withEntitlementsPlist(config, (mod) => {
    delete mod.modResults[KEY];
    return mod;
  });
};
module.exports.KEY = KEY;
