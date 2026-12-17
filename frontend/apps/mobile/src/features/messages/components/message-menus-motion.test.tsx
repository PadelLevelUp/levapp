/**
 * MOBILE-ANDROID-RUNTIME-24 (`mobile.android-runtime` rule 8): the two message menus — the long-press menu
 * on a bubble and the chat's more-options menu — open visible on Android. On Expo SDK 58 the long-press
 * menu's fade-in left its content at opacity 0 behind a mounted backdrop (B-089 face B; flow 09 on the
 * Android lane, 2 runs of 2, #1204), so on Android they carry no layout animation, as dialogs already do;
 * iOS keeps the shared 150 ms fade. And no component passes a raw reanimated `entering` / `exiting`.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { Platform } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderNative } from "@/test/render-native";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "pt" } }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@expo/vector-icons", async () => {
  const { View } = await import("react-native");
  return { Ionicons: (p: { testID?: string }) => React.createElement(View, { testID: p.testID } as object) };
});
vi.mock("@/lib/haptics", () => ({ lightImpact: () => {} }));
vi.mock("@/lib/android-back", () => ({ useAndroidBack: () => {} }));
vi.mock("@rn-primitives/portal", () => ({ Portal: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
// The animated wrapper renders as a View that carries the motion it was given, so a test can read it.
vi.mock("react-native-reanimated", async () => {
  const { View } = await import("react-native");
  const builder = (kind: string) => ({ duration: (ms: number) => ({ kind, ms }) });
  const AnimatedView = ({ entering, exiting, children, ...rest }: { entering?: unknown; exiting?: unknown; children?: React.ReactNode }) =>
    React.createElement(View, { ...rest, testID: "menu-motion", motion: { entering, exiting } } as object, children);
  return { default: { View: AnimatedView }, FadeIn: builder("FadeIn"), FadeOut: builder("FadeOut") };
});

const { MessageContextMenu } = await import("./message-context-menu");
const { ChatMoreOptionsMenu } = await import("./chat-more-options-menu");

afterEach(() => {
  Platform.OS = "ios";
});

type Motion = { entering: unknown; exiting: unknown };
const motionOf = async (el: React.ReactElement): Promise<Motion> =>
  (await renderNative(el)).byTestId("menu-motion").props.motion as Motion;

const longPressMenu = () => (
  <MessageContextMenu anchor={{ x: 10, y: 10 }} isMine onClose={() => undefined} onReport={() => undefined}
    onReaction={() => undefined} onDelete={() => undefined} />
);
const optionsMenu = () => (
  <ChatMoreOptionsMenu isBlocked={false} onClose={() => undefined} onToggleBlock={() => undefined} onReport={() => undefined} />
);

describe("message menus motion (MOBILE-ANDROID-RUNTIME-24)", () => {
  it("[MOBILE-ANDROID-RUNTIME-24] the long-press menu has no layout animation on Android", async () => {
    Platform.OS = "android";
    expect(await motionOf(longPressMenu())).toEqual({ entering: undefined, exiting: undefined });
  });

  it("[MOBILE-ANDROID-RUNTIME-24] the chat options menu has no layout animation on Android", async () => {
    Platform.OS = "android";
    expect(await motionOf(optionsMenu())).toEqual({ entering: undefined, exiting: undefined });
  });

  it("[MOBILE-ANDROID-RUNTIME-24] both menus fade in and out over 150 ms on iOS", async () => {
    Platform.OS = "ios";
    const fade = { entering: { kind: "FadeIn", ms: 150 }, exiting: { kind: "FadeOut", ms: 150 } };
    expect(await motionOf(longPressMenu())).toEqual(fade);
    expect(await motionOf(optionsMenu())).toEqual(fade);
  });

  it("[MOBILE-ANDROID-RUNTIME-24] no component passes a raw reanimated entering or exiting", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const mobile = path.resolve(here, "../../../..");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== "node_modules" && entry.name !== "__fixtures__") walk(p);
        } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
          const lines = fs.readFileSync(p, "utf8").split("\n");
          lines.forEach((line, i) => {
            const m = line.match(/\b(entering|exiting)=\{([^}]*)\}/);
            if (m && !/^dialog(Entering|Exiting)\(\)$/.test(m[2].trim())) {
              offenders.push(`${path.relative(mobile, p)}:${i + 1} ${m[0]}`);
            }
          });
        }
      }
    };
    walk(path.join(mobile, "src"));
    walk(path.join(mobile, "app"));
    expect(offenders).toEqual([]);
  });
});
