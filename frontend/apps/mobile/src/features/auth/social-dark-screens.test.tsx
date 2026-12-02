/**
 * auth.social-sign-in criterion 15 (PAD-618), on the real screens: with no Google iOS client id the
 * sign-in and sign-up screens render their forms without a provider button or an error; with one,
 * both show the buttons (so the first half can fail).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import type { ReactNode } from "react";
import { Platform } from "react-native";
import { renderNative } from "@/test/render-native";

const isAvailableAsync = vi.hoisted(() => vi.fn());

vi.mock("@/auth/AuthContext", () => ({ useAuth: () => ({ login: vi.fn(), refreshUser: vi.fn(), register: vi.fn() }) }));
vi.mock("expo-router", () => ({ router: { replace: vi.fn(), push: vi.fn() }, useLocalSearchParams: () => ({}) }));
vi.mock("expo-status-bar", () => ({ StatusBar: () => null }));
vi.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
vi.mock("@/components/brand/LevAppMark", () => ({ LevAppMark: () => null }));
vi.mock("@/features/settings/build-info", () => ({ TestServerNotice: () => null }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "pt" } }),
}));
vi.mock("@levelup/config", async (orig) => ({ ...(await orig<Record<string, unknown>>()), CONTACT_EMAIL: "help@example.test" }));
vi.mock("@/lib/config", () => ({
  PRIVACY_POLICY_URL: "https://levapp.app/privacy",
  TERMS_URL: "https://levapp.app/terms",
  legalUrl: (base: string) => base,
}));
vi.mock("@/auth/pendingJoin", () => ({ consumePendingJoin: () => null }));
vi.mock("@/auth/pendingClaim", () => ({ consumePendingClaim: () => null }));
vi.mock("@levelup/api", () => ({ authApi: { socialSignIn: vi.fn(), reapplyCoachApproval: vi.fn() }, getApi: vi.fn() }));
vi.mock("expo-apple-authentication", async () => {
  const { View } = await import("react-native");
  const { createElement: h } = await import("react");
  return {
    isAvailableAsync,
    signInAsync: vi.fn(),
    AppleAuthenticationScope: { FULL_NAME: 0, EMAIL: 1 },
    AppleAuthenticationButtonType: { CONTINUE: 5 },
    AppleAuthenticationButtonStyle: { BLACK: 2 },
    AppleAuthenticationButton: (p: { testID?: string }) => h(View, { testID: p.testID } as never),
  };
});
vi.mock("expo-crypto", () => ({ CryptoDigestAlgorithm: { SHA256: "SHA-256" }, getRandomBytesAsync: vi.fn(), digestStringAsync: vi.fn() }));
vi.mock("expo-web-browser", () => ({ maybeCompleteAuthSession: vi.fn() }));
vi.mock("expo-auth-session", () => ({ exchangeCodeAsync: vi.fn() }));
vi.mock("expo-auth-session/providers/google", () => ({
  discovery: {},
  useIdTokenAuthRequest: () => [{}, null, vi.fn()],
}));
vi.mock("@/components/ui/select", async () => {
  const { View } = await import("react-native");
  const Pass = (p: { children?: ReactNode }) => createElement(View, null, p.children);
  return { Select: Pass, SelectContent: Pass, SelectItem: () => null, SelectTrigger: Pass, SelectValue: () => null };
});
vi.mock("react-native", async (orig) => {
  const rn = await orig<Record<string, unknown>>();
  return { ...rn, Linking: { openURL: vi.fn() }, Keyboard: { dismiss: () => {} }, KeyboardAvoidingView: rn.View };
});

import LoginScreen from "../../../app/login";
import SignUpScreen from "../../../app/signup";

beforeEach(() => {
  Platform.OS = "ios";
  isAvailableAsync.mockReset().mockResolvedValue(true);
});
afterEach(() => vi.unstubAllEnvs());

describe.each([
  ["sign-in screen", LoginScreen, "login-username"],
  ["sign-up screen", SignUpScreen, "signup-submit"],
])("%s", (_name, Screen, formTestId) => {
  it.each([[""], ["   "], [undefined]])("[AUTH-SOCIAL-SIGN-IN-15] renders its form with no provider button when the id is %j", async (id) => {
    vi.stubEnv("EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID", id);
    const n = await renderNative(createElement(Screen));
    await n.flush();
    expect(n.queryByTestId(formTestId)).not.toBeNull();
    expect(n.queryByTestId("social-google")).toBeNull();
    expect(n.queryByTestId("social-apple")).toBeNull();
    expect(n.queryByTestId("social-error")).toBeNull();
  });
  it("[AUTH-SOCIAL-SIGN-IN-15] shows both buttons once the id is in the build", async () => {
    vi.stubEnv("EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID", "abc.apps.googleusercontent.com");
    const n = await renderNative(createElement(Screen));
    await n.flush();
    expect(n.queryByTestId("social-google")).not.toBeNull();
    expect(n.queryByTestId("social-apple")).not.toBeNull();
  });
});
