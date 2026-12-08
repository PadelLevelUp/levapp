/**
 * calendar.blocks criterion -11 (PAD-949) on web: the weekday chips of a recurring block's edit form read in the
 * app's language. `t` resolves against the real Portuguese locale files, so a hardcoded English letter fails.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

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
const calendarApi = vi.hoisted(() => ({ getCalendarBlock: vi.fn(), editCalendarBlock: vi.fn(), deleteCalendarBlock: vi.fn() }));
vi.mock("@/api/calendar", () => calendarApi);

import { EventDetailSheet } from "./EventDetailSheet";

const block = { id: 5, type: "personal", title: null, description: null, isRecurring: true, recurrenceRule: { frequency: "weekly", daysOfWeek: [1, 3] }, recurrenceEnd: "2027-01-31", blocksAutoInvitations: false, date: "2026-12-02", startTime: "08:00", endTime: "09:00" };
const event = { id: "block-5-x", originalId: 5, type: "block", date: "2026-12-02", startTime: "08:00", endTime: "09:00", title: "Fora" } as never;

afterEach(() => vi.clearAllMocks());

describe("the weekday chips of a block's edit sheet (PAD-949)", () => {
  it("[CALENDAR-BLOCKS-11] the chips read in the app's language, Monday first", async () => {
    calendarApi.getCalendarBlock.mockResolvedValue(block);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EventDetailSheet event={event} open onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />
      </QueryClientProvider>
    );
    fireEvent.click(await screen.findByTestId("event-detail-edit"));
    const chips = [1, 2, 3, 4, 5, 6, 0].map((d) => screen.getByTestId(`event-detail-day-${d}`).textContent);
    expect(chips).toEqual(["S", "T", "Q", "Q", "S", "S", "D"]);
    expect(screen.getByTestId("event-detail-day-3").getAttribute("aria-label")).toBe("Qua");
  });
});
