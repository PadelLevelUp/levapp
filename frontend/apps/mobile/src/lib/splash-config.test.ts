import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The native launch screen shows our splash asset (PAD-146; scripts/verify-native-splash.sh guards
 * the archive). Expo SDK 58 moved the splash config plugins from @expo/prebuild-config into
 * expo-splash-screen, and that plugin acts only on its own props: the top-level `splash` key is
 * ignored, and SDK 58's prebuild wrote a launch screen with no image ("Could not load the
 * SplashScreen image" at launch; verify:splash failed on the PAD-512 archive runs, 2026-12-10).
 * The config now lives in the plugin entry, with the values SDK 54 derived from the old key.
 */
const MOBILE = path.resolve(__dirname, "..", "..");
const appJson = JSON.parse(fs.readFileSync(path.join(MOBILE, "app.json"), "utf8")).expo;
const pluginEntry = (appJson.plugins as unknown[]).find(
  (p): p is [string, Record<string, unknown>] => Array.isArray(p) && p[0] === "expo-splash-screen",
);
const pluginDir = path.dirname(require.resolve("expo-splash-screen/package.json", { paths: [MOBILE] }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { getIosSplashConfig } = require(path.join(pluginDir, "plugin/build/getIosSplashConfig.js"));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { getAndroidSplashConfig } = require(path.join(pluginDir, "plugin/build/getAndroidSplashConfig.js"));

describe("splash config (Expo SDK 58)", () => {
  it("configures the splash through the expo-splash-screen plugin, not the top-level key SDK 58 ignores", () => {
    expect(pluginEntry, "app.json has no expo-splash-screen plugin entry").toBeDefined();
    expect(appJson.splash).toBeUndefined();
    expect(fs.existsSync(path.join(MOBILE, String(pluginEntry![1].image)))).toBe(true);
  });

  it("gives iOS what SDK 54 derived from the old key: full-screen cover image on #0d1a30", () => {
    const ios = getIosSplashConfig(pluginEntry![1]);
    expect(ios).toMatchObject({
      image: "./assets/splash-icon.png",
      backgroundColor: "#0d1a30",
      resizeMode: "cover",
      enableFullScreenImage_legacy: true,
      imageWidth: 200,
    });
  });

  it("gives Android the same image, colour, cover mode and 200 width as SDK 54 did", () => {
    const android = getAndroidSplashConfig(pluginEntry![1]);
    expect(android).toMatchObject({
      image: "./assets/splash-icon.png",
      backgroundColor: "#0d1a30",
      resizeMode: "cover",
      imageWidth: 200,
      xxxhdpi: "./assets/splash-icon.png",
    });
  });
});
