/**
 * settings.language SETTINGS-LANGUAGE-14 (iOS): every birth-date field takes its placeholder from
 * `auth.signup.birthDatePlaceholder` ("DD/MM/YYYY" in English, "DD/MM/AAAA" in Portuguese), never the Portuguese
 * literal. The six screens are read as source (each mounts a whole form); profile-section.test.tsx renders one of
 * them in English.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const MOBILE = resolve(__dirname, "../../..");
const LOCALES = resolve(MOBILE, "../../src/locales");
const SCREENS = [
  "app/legal-catch-up.tsx",
  "app/signup.tsx",
  "src/features/settings/profile-section.tsx",
  "src/features/auth/CoachInviteScreen.tsx",
  "src/features/auth/PlayerInviteScreen.tsx",
  "src/features/auth/RegisterScreen.tsx",
];

describe("the iOS birth-date placeholder", () => {
  it("[SETTINGS-LANGUAGE-14] reads DD/MM/YYYY in English and DD/MM/AAAA in Portuguese", () => {
    const en = JSON.parse(readFileSync(resolve(LOCALES, "en/auth.json"), "utf8"));
    const pt = JSON.parse(readFileSync(resolve(LOCALES, "pt/auth.json"), "utf8"));
    expect(en.auth.signup.birthDatePlaceholder).toBe("DD/MM/YYYY");
    expect(pt.auth.signup.birthDatePlaceholder).toBe("DD/MM/AAAA");
  });

  it.each(SCREENS)("[SETTINGS-LANGUAGE-14] %s takes the placeholder from the key, not a literal", (file) => {
    const src = readFileSync(resolve(MOBILE, file), "utf8");
    expect(src).not.toMatch(/["']DD\/MM\/AAAA["']/);
    expect(src).toContain('t("auth.signup.birthDatePlaceholder")');
  });
});
