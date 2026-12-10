import { createElement, useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { CoachPlayer } from "@levelup/types";

import { renderNative } from "@/test/render-native";

// The interpolated count is appended so a test can read what a label was given.
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key}|${Object.values(opts).join("|")}` : key),
  }),
}));
vi.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
vi.mock("@/components/ui/input", async () => {
  const { TextInput } = await import("react-native");
  return { Input: (p: Record<string, unknown>) => createElement(TextInput, p) };
});
// @rn-primitives/tabs, reduced to its contract: a trigger selects its value, a content
// renders only while its value is selected.
vi.mock("@/components/ui/tabs", async () => {
  const React = await import("react");
  const { Pressable, View } = await import("react-native");
  const Ctx = React.createContext<{ value: string; onValueChange: (v: string) => void }>({ value: "", onValueChange: () => {} });
  return {
    Tabs: (p: { value: string; onValueChange: (v: string) => void; children: ReactNode }) =>
      createElement(Ctx.Provider, { value: { value: p.value, onValueChange: p.onValueChange } }, createElement(View, null, p.children)),
    TabsList: (p: { children: ReactNode }) => createElement(View, null, p.children),
    TabsTrigger: (p: { value: string; testID?: string; children: ReactNode }) => {
      const c = React.useContext(Ctx);
      return createElement(Pressable, { testID: p.testID, onPress: () => c.onValueChange(p.value) }, p.children);
    },
    TabsContent: (p: { value: string; children: ReactNode }) => {
      const c = React.useContext(Ctx);
      return c.value === p.value ? createElement(View, null, p.children) : null;
    },
  };
});

import { PlayerSelector } from "./player-selector";

const player = (id: string, name: string): CoachPlayer =>
  ({ id: `cp-${id}`, playerId: id, name, levelId: "1" }) as unknown as CoachPlayer;
const ROSTER = ["1", "2", "3", "4", "5"].map((id) => player(id, `Student ${id}`));

/** The picker as a screen holds it: the chosen ids in state, toggled by onToggle. */
function Holder({ players, loading, initial = [] }: { players: CoachPlayer[]; loading?: boolean; initial?: string[] }) {
  const [ids, setIds] = useState<string[]>(initial);
  return createElement(PlayerSelector, {
    players,
    levels: [],
    selectedPlayerIds: ids,
    classLevelId: null,
    loading,
    onToggle: (id: string) => setIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])),
  } as never);
}

const rendered = (n: Awaited<ReturnType<typeof renderNative>>) => JSON.stringify(n.root.toJSON());

describe("PlayerSelector (classes.create rule 10, classes.edit rule 9)", () => {
  it("applies no cap: a fifth student can be ticked, and the tab shows the count", async () => {
    const n = await renderNative(createElement(Holder, { players: ROSTER }));
    await n.press("player-selector-tab-all");
    for (const id of ["1", "2", "3", "4", "5"]) await n.press(`player-selector-row-${id}`);
    expect(rendered(n)).toContain("calendar.playerSelector.participants|5");
    await n.press("player-selector-tab-participants");
    for (const id of ["1", "2", "3", "4", "5"]) expect(n.queryByTestId(`player-selector-row-${id}`)).not.toBeNull();
  });

  it("while the roster loads, the chosen tab says loading, not 'no participants selected'", async () => {
    const n = await renderNative(createElement(Holder, { players: [], loading: true, initial: ["1", "2"] }));
    expect(n.queryByTestId("player-selector-loading")).not.toBeNull();
    expect(rendered(n)).not.toContain("calendar.playerSelector.noParticipantsSelected");
  });

  it("with no student chosen and the roster loaded, it says so", async () => {
    const n = await renderNative(createElement(Holder, { players: ROSTER }));
    expect(n.queryByTestId("player-selector-loading")).toBeNull();
    expect(rendered(n)).toContain("calendar.playerSelector.noParticipantsSelected");
  });

  it("[CLASSES-CREATE-13] PAD-518: picking a student from search results clears the search; unticking does not", async () => {
    const n = await renderNative(createElement(Holder, { players: ROSTER }));
    await n.press("player-selector-tab-all");
    await n.changeText("player-selector-search", "Student 3");
    await n.press("player-selector-row-3");
    expect(n.byTestId("player-selector-search").props.value).toBe("");
    await n.press("player-selector-tab-participants");
    expect(n.queryByTestId("player-selector-row-3")).not.toBeNull();
    await n.press("player-selector-tab-all");
    await n.changeText("player-selector-search", "Student 3");
    await n.press("player-selector-row-3"); // unticks
    expect(n.byTestId("player-selector-search").props.value).toBe("Student 3");
  });
});

describe("PlayerSelector shows every student's level (PAD-527)", () => {
  const LEVELS = [
    { id: "1", code: "I1", label: "Intermédio" },
    { id: "2", code: "B2", label: "Base" },
  ];
  const levelled = (id: string, name: string, levelId: string | null): CoachPlayer =>
    ({ id: `cp-${id}`, playerId: id, name, levelId }) as unknown as CoachPlayer;
  const STUDENTS = [levelled("1", "Rui", "1"), levelled("2", "Sara", "2"), levelled("3", "Tomé", null)];

  async function chips(classLevelId: string | null) {
    const n = await renderNative(
      createElement(PlayerSelector, {
        players: STUDENTS, levels: LEVELS, selectedPlayerIds: [], classLevelId, onToggle: () => {},
      } as never)
    );
    await n.press("player-selector-tab-all");
    // SETTINGS-LANGUAGE-16: the chip's state for tests is a testID on its text, not the label VoiceOver reads.
    const read = (id: string) =>
      (["same", "other", "none"] as const).map((m) => (n.queryByTestId(`player-level-chip-${id}-${m}`) ? `level-${m}` : null)).find(Boolean) ?? null;
    return { rui: read("1"), sara: read("2"), tome: read("3") };
  }

  async function labels(classLevelId: string | null) {
    const n = await renderNative(
      createElement(PlayerSelector, {
        players: STUDENTS, levels: LEVELS, selectedPlayerIds: [], classLevelId, onToggle: () => {},
      } as never)
    );
    await n.press("player-selector-tab-all");
    const read = (id: string) => n.queryByTestId(`player-level-chip-${id}`)?.props.accessibilityLabel ?? null;
    return { rui: read("1"), sara: read("2"), tome: read("3") };
  }

  it("[SETTINGS-LANGUAGE-16] VoiceOver reads the level and whether it is the class's, in words, never a code", async () => {
    expect(await labels("1")).toEqual({
      rui: "calendar.playerSelector.levelChipSame|I1",
      sara: "calendar.playerSelector.levelChipOther|B2",
      tome: "calendar.playerSelector.levelChipOther|calendar.playerSelector.noLevel",
    });
    expect(await labels(null)).toEqual({
      rui: "calendar.playerSelector.levelChip|I1",
      sara: "calendar.playerSelector.levelChip|B2",
      tome: null,
    });
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    for (const lang of ["pt", "en"]) {
      const sel = JSON.parse(readFileSync(resolve(__dirname, `../../../../../src/locales/${lang}/calendar.json`), "utf8")).calendar.playerSelector;
      for (const k of ["levelChip", "levelChipSame", "levelChipOther"]) expect(sel[k], `${lang} ${k}`).toContain("{{level}}");
    }
  });

  it("[CLASSES-CREATE-2] marks the class's level as same, another level or none as other", async () => {
    expect(await chips("1")).toEqual({ rui: "level-same", sara: "level-other", tome: "level-other" });
  });

  it("[CLASSES-CREATE-2] is neutral for a class with no level, and a student with no level shows no chip", async () => {
    expect(await chips(null)).toEqual({ rui: "level-none", sara: "level-none", tome: null });
  });
});
