/**
 * auth.social-sign-in criterion 15 (PAD-618): the Google iOS client id has one home,
 * public-build-env.json; eas.json carries the same value, ios-release.sh takes it from the file
 * whatever the shell holds, and the Sign in with Apple entitlement exists only with an id.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const requireCjs = createRequire(import.meta.url);
const root = resolve(__dirname, "../..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const KEY = "EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID";

describe("public build env", () => {
  it("[AUTH-SOCIAL-SIGN-IN-15] eas.json carries the value public-build-env.json holds", () => {
    const home = JSON.parse(read("public-build-env.json")) as Record<string, string>;
    expect(typeof home[KEY]).toBe("string");
    const eas = JSON.parse(read("eas.json")) as { build: Record<string, { env?: Record<string, string> }> };
    for (const profile of ["preview", "production"]) {
      expect(eas.build[profile].env?.[KEY], profile).toBe(home[KEY]);
    }
  });

  it("[AUTH-SOCIAL-SIGN-IN-15] ios-release.sh takes the value from the file, whatever the shell holds, and stops when it cannot read it", () => {
    const dir = mkdtempSync(join(tmpdir(), "pbe-"));
    mkdirSync(join(dir, "scripts"));
    copyFileSync(resolve(root, "scripts/public-build-env.sh"), join(dir, "scripts/public-build-env.sh"));
    writeFileSync(join(dir, "public-build-env.json"), JSON.stringify({ [KEY]: " from-file " }));
    const run = (env: Record<string, string>) =>
      spawnSync("bash", ["-c", `MOBILE='${dir}' . '${dir}/scripts/public-build-env.sh' && printf '%s' "$${KEY}"`], {
        env: { PATH: process.env.PATH ?? "", ...env } as unknown as NodeJS.ProcessEnv,
        encoding: "utf8",
      });
    expect(run({ [KEY]: "from-the-shell" }).stdout).toBe("from-file");
    unlinkSync(join(dir, "public-build-env.json"));
    const missing = run({ [KEY]: "from-the-shell" });
    expect(missing.status).not.toBe(0);
    expect(missing.stdout).toBe("");
    // The release script really sources that file, and a failure stops it.
    expect(read("scripts/ios-release.sh")).toContain('. "$MOBILE/scripts/public-build-env.sh" || exit 2');
  });

  it("[AUTH-SOCIAL-SIGN-IN-15] the Apple entitlement and plugin are added only for a non-empty id", () => {
    const config = JSON.parse(read("app.json")).expo;
    expect(config.ios.usesAppleSignIn).toBeUndefined();
    expect(JSON.stringify(config.plugins)).not.toContain("expo-apple-authentication");
    const { withAppleSignInWhenConfigured: apply } = requireCjs("../../app.config.js");
    for (const empty of ["", "  ", undefined]) {
      const off = apply(config, { [KEY]: empty });
      expect(off.ios.usesAppleSignIn).toBeUndefined();
      expect(off.plugins).not.toContain("expo-apple-authentication");
      // Expo links expo-apple-authentication's own plugin by itself; the gate takes its entitlement out.
      expect(off.plugins).toContain("./plugins/with-apple-sign-in-gate");
    }
    const gate = requireCjs("../../plugins/with-apple-sign-in-gate.js");
    expect(gate.KEY).toBe("com.apple.developer.applesignin");
    const on = apply(config, { [KEY]: "abc.apps.googleusercontent.com" });
    expect(on.ios.usesAppleSignIn).toBe(true);
    expect(on.plugins).toContain("expo-apple-authentication");
    expect(on.plugins).not.toContain("./plugins/with-apple-sign-in-gate");
    expect(on.ios.bundleIdentifier).toBe(config.ios.bundleIdentifier);
  });
});
