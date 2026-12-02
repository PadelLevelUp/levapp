/**
 * auth.social-sign-in criterion 15 (PAD-618): the Google iOS client id has one home,
 * public-build-env.json; eas.json carries the same value and ios-release.sh exports it.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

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
  it("[AUTH-SOCIAL-SIGN-IN-15] ios-release.sh exports the value from that file", () => {
    const sh = read("scripts/ios-release.sh");
    expect(sh).toContain(`export ${KEY}=`);
    expect(sh).toContain("public-build-env.json");
  });
});
