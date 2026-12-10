/**
 * settings.language SETTINGS-LANGUAGE-15 (iOS): the board's feeder caption reads `training.board.tools.feeder`,
 * upper-cased, so an English board says "FEEDER", never the Portuguese literal "ALIMENTADOR". `t` reads the real en
 * training.json; react-native-svg is a host stub.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as React from "react";
import type { ReactTestInstance } from "react-test-renderer";
import type { CourtDiagramV2 } from "@levelup/types";
import { describe, expect, it, vi } from "vitest";
import { renderNative } from "@/test/render-native";

const en = vi.hoisted(() => ({ dict: {} as Record<string, unknown> }));
en.dict = JSON.parse(readFileSync(resolve(__dirname, "../../../../../../src/locales/en/training.json"), "utf8"));
function enT(key: string): string {
  const raw = key.split(".").reduce<unknown>((n, p) => (n && typeof n === "object" ? (n as Record<string, unknown>)[p] : undefined), en.dict);
  return typeof raw === "string" ? raw : key;
}
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: enT, i18n: { language: "en" } }) }));
vi.mock("react-native-svg", async () => {
  const { createElement: h } = await import("react");
  const host = (name: string) => (props: Record<string, unknown>) => h(name, props);
  return {
    default: host("Svg"), Circle: host("Circle"), Defs: host("Defs"), G: host("G"), Line: host("Line"),
    LinearGradient: host("LinearGradient"), Path: host("Path"), Polygon: host("Polygon"), Polyline: host("Polyline"),
    Rect: host("Rect"), Stop: host("Stop"), Text: host("SvgText"),
  };
});

import { CourtSurface } from "./court-surface";

function textOf(node: ReactTestInstance | string): string {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join(" ");
}

const diagram = { version: 2, mode: "free", pieces: [{ id: "f1", kind: "feeder", x: 50, y: 20 }], steps: [] } as unknown as CourtDiagramV2;

describe("the iOS board's feeder caption", () => {
  it("[SETTINGS-LANGUAGE-15] reads FEEDER on an English board", async () => {
    const n = await renderNative(<CourtSurface diagram={diagram} width={340} height={600} />);
    const all = textOf(n.root.root as unknown as ReactTestInstance);
    expect(all).toContain("FEEDER");
    expect(all).not.toContain("ALIMENTADOR");
  });
});
