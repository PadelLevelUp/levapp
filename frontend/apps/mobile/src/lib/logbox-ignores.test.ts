import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Dev-build LogBox toasts sit over the tab bar and swallow taps (for people on Debug builds and for
 * Maestro). app/_layout.tsx ignores the known-noisy warnings that come from libraries, not from us.
 * PAD-512: React Native 0.88 deprecates ImageBackground and NativeWind's runtime
 * (react-native-css-interop) reads it at startup, before app/_layout.tsx registers its ignores, so
 * RN raised its "Open debugger to view warnings." toast over the tab bar on every Debug launch; the
 * iOS simulator walk's tab taps failed under it (2026-12-09).
 */
const MOBILE = path.resolve(__dirname, "..", "..");
const layout = fs.readFileSync(path.join(MOBILE, "app", "_layout.tsx"), "utf8");
const ignoreBlock = /LogBox\.ignoreLogs\(\[([\s\S]*?)\]\);/.exec(layout)?.[1] ?? "";

describe("LogBox ignores in app/_layout.tsx", () => {
  it("ignores the ImageBackground deprecation that NativeWind's runtime raises on RN 0.88", () => {
    expect(ignoreBlock).toContain('"ImageBackground is deprecated"');
  });

  it("ignores RN 0.88's 'Open debugger to view warnings.' notice, which a warning fired before the ignores raises", () => {
    expect(ignoreBlock).toContain('"Open debugger to view warnings"');
    // The notice's text in React Native itself, so a rename upstream fails here, not on a device.
    const logBoxData = fs.readFileSync(
      require.resolve("react-native/Libraries/LogBox/Data/LogBoxData.js", { paths: [MOBILE] }),
      "utf8",
    );
    expect(logBoxData).toContain("content: 'Open debugger to view warnings.'");
  });

  it("the warning's source is still a library, not app code (else fix the code instead of ignoring it)", () => {
    const interop = fs.readFileSync(
      require.resolve("react-native-css-interop/dist/runtime/components.js", { paths: [MOBILE] }),
      "utf8",
    );
    expect(interop).toMatch(/ImageBackground/);
    const ownSources = ["app", "src"].flatMap((dir) =>
      fs.readdirSync(path.join(MOBILE, dir), { recursive: true, encoding: "utf8" })
        .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f))
        .map((f) => fs.readFileSync(path.join(MOBILE, dir, f), "utf8")),
    );
    expect(ownSources.length).toBeGreaterThan(100);
    const uses = /<ImageBackground\b|import[^;]*\bImageBackground\b[^;]*from/;
    expect(ownSources.filter((text) => uses.test(text))).toEqual([]);
  });
});
