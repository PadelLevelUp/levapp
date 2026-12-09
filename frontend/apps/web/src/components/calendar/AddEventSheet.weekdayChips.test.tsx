/**
 * calendar.blocks criterion -12 (PAD-970) on web: the weekday chips of the create-block sheet read in the
 * app's language, Monday first, each named by its day. `t` resolves against the real Portuguese locale files,
 * so a hardcoded English letter fails.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

type Dict = Record<string, unknown>;
const pt = vi.hoisted(() => ({}) as Dict);
vi.mock("react-i18next", async (importOriginal) => {
  const fsx = await import("node:fs");
  const pathx = await import("node:path");
  const dir = pathx.resolve(pathx.dirname((await import("node:url")).fileURLToPath(import.meta.url)), "../../../../../src/locales/pt");
  for (const ns of ["availability", "calendar"]) Object.assign(pt, JSON.parse(fsx.readFileSync(pathx.join(dir, `${ns}.json`), "utf8")));
  return {
    ...(await importOriginal<typeof import("react-i18next")>()),
    useTranslation: () => ({
      t: (key: string, o?: Record<string, string>) => {
        const leaf = key.split(".").reduce<unknown>((node, k) => (node as Dict | undefined)?.[k], pt);
        return (typeof leaf === "string" ? leaf : key).replace(/\{\{(\w+)\}\}/g, (_, n: string) => o?.[n] ?? "");
      },
      i18n: { language: "pt" },
    }),
  };
});
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { AddEventSheet } from "./AddEventSheet";

afterEach(() => vi.clearAllMocks());

describe("the weekday chips of the create-block sheet (PAD-970)", () => {
  it("[CALENDAR-BLOCKS-12] the chips read in the app's language, Monday first, each named by its day", () => {
    render(<AddEventSheet open onClose={vi.fn()} initialDate={new Date(2026, 11, 2)} onSave={vi.fn()} />);
    fireEvent.click(document.getElementById("event-recurring") as HTMLElement);
    const chips = [1, 2, 3, 4, 5, 6, 0].map((d) => screen.getByTestId(`event-add-day-${d}`).textContent);
    expect(chips).toEqual(["S", "T", "Q", "Q", "S", "S", "D"]);
    expect(screen.getByTestId("event-add-day-3").getAttribute("aria-label")).toBe("Qua");
  });
});
