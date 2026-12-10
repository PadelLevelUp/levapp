/**
 * settings.tutorials NT5 (SETTINGS-TUTORIALS-19) on iOS: the "why isn't ... invited?" lookup's verdict on a
 * new-engine class reads the engine's answer per open spot type (the same helper and test ids as web), never
 * the old engine's single headline. `t` reads the real pt locale files.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import type { ReactTestInstance } from "react-test-renderer";
import type { EngineExplain } from "@levelup/types";
import { describeEligibilityFailure, resolveText } from "@levelup/config";
import { renderNative } from "@/test/render-native";

const PT = Object.assign(
  {},
  ...["tutorials", "players", "calendar", "eligibility"].map((ns) => {
    try {
      return JSON.parse(readFileSync(resolve(__dirname, `../../../../../src/locales/pt/${ns}.json`), "utf8"));
    } catch {
      return {};
    }
  }),
) as Record<string, unknown>;

function ptT(key: string, params?: Record<string, unknown>): string {
  const raw = key.split(".").reduce<unknown>((n, p) => (n && typeof n === "object" ? (n as Record<string, unknown>)[p] : undefined), PT);
  if (typeof raw !== "string") return key;
  return raw.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params?.[name] ?? ""));
}

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: ptT, i18n: { language: "pt" } }) }));

import { EngineLookupVerdict } from "./understand-invites-new-engine";

const failure = { attribute: "level", operation: "same_as_class", actual: "I1", threshold: "B1", ladder_distance: 1, reason: "above" };
const answer: EngineExplain = {
  engine: "new",
  playerId: "s7",
  name: "Student Seven",
  spotTypes: [
    { side: "left", levelId: 3, levelLabel: "M3", stage: "not_in_pool", tier: null, rank: null,
      reasons: [{ code: "eligibility", failures: [failure as never] }] },
    { side: "right", levelId: null, levelLabel: null, stage: "waiting", tier: 3, rank: 2 },
  ],
};

function textOf(node: ReactTestInstance | string): string {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

describe("EngineLookupVerdict (NT5, iOS)", () => {
  it("[SETTINGS-TUTORIALS-19] explains a student on a new-engine class per spot type", async () => {
    const n = await renderNative(<EngineLookupVerdict verdict={answer} name="Student Seven" />);
    const left = textOf(n.byTestId("tutorial-verdict-type-left-3"));
    expect(left).toContain(ptT("players.sideLeft"));
    expect(left).toContain("M3");
    expect(left).toContain(resolveText(ptT, describeEligibilityFailure(failure as never)));
    const right = textOf(n.byTestId("tutorial-verdict-type-right-any"));
    expect(right).toContain(ptT("tutorials.engine.stage.waiting"));
    expect(right).toContain("#2");
    expect(textOf(n.byTestId("tutorial-verdict"))).toContain("Student Seven");
  });

  it("[SETTINGS-TUTORIALS-20] an answer with no spot type reads the fallback line", async () => {
    const empty: EngineExplain = { ...answer, spotTypes: [] };
    const n = await renderNative(<EngineLookupVerdict verdict={empty} name="Student Seven" />);
    const verdict = textOf(n.byTestId("tutorial-verdict"));
    expect(ptT("tutorials.engine.other")).toBe("Outro motivo");
    expect(verdict).toContain("Student Seven");
    expect(verdict).toContain("Outro motivo");
  });
});
