/**
 * settings.language SETTINGS-LANGUAGE-15 (web): the board's feeder caption reads `training.board.tools.feeder`,
 * upper-cased, so an English board says "FEEDER", never the Portuguese literal "ALIMENTADOR". `t` reads the real en
 * training.json.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CourtDiagramV2 } from "@/types/training";

const en = vi.hoisted(() => ({ dict: {} as Record<string, unknown> }));
en.dict = JSON.parse(readFileSync(resolve(__dirname, "../../../../../../src/locales/en/training.json"), "utf8"));
function enT(key: string): string {
  const raw = key.split(".").reduce<unknown>((n, p) => (n && typeof n === "object" ? (n as Record<string, unknown>)[p] : undefined), en.dict);
  return typeof raw === "string" ? raw : key;
}
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: enT, i18n: { language: "en" } }) }));

import { CourtSurface } from "./CourtSurface";

const diagram = { version: 2, mode: "free", pieces: [{ id: "f1", kind: "feeder", x: 50, y: 20 }], steps: [] } as unknown as CourtDiagramV2;

describe("the web board's feeder caption", () => {
  it("[SETTINGS-LANGUAGE-15] reads FEEDER on an English board", () => {
    const { container } = render(<CourtSurface diagram={diagram} />);
    expect(container.textContent).toContain("FEEDER");
    expect(container.textContent).not.toContain("ALIMENTADOR");
  });
});
