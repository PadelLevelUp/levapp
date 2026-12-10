/**
 * classes.edit criterion -26 (PAD-970) on web: the weekday chips of a recurring class's edit form read in the
 * app's language, Monday first, and each chip is named by its day. `t` resolves against the real Portuguese
 * locale files, so a hardcoded English letter fails.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { CalendarEvent } from "@levelup/types";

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
vi.mock("@/auth/AuthContext", () => ({ useAuth: () => ({ token: "t", user: { id: 1, roles: ["coach"] } }) }));
vi.mock("@/api/events", () => ({ subscribeAppEvents: () => () => undefined }));
const api = vi.hoisted(() => ({ getApprovalState: vi.fn(), getClassInstance: vi.fn() }));
vi.mock("@/api/notificationEngine", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getApprovalState: api.getApprovalState,
}));
vi.mock("@/api/classes", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getClassInstance: api.getClassInstance,
}));

import { ClassDetailSheet } from "./ClassDetailSheet";

const event = {
  model: "LessonInstance", originalId: 7, id: "class-7-2099-10-19", type: "class", isRecurring: true,
  title: "Class", date: "2099-10-19", startTime: "09:00", endTime: "10:30", color: "#1355DC", openSpot: false,
} as unknown as CalendarEvent;

afterEach(() => vi.clearAllMocks());

describe("the weekday chips of a class's edit sheet (PAD-970)", () => {
  it("[CLASSES-EDIT-26] the chips read in the app's language, Monday first, each named by its day", async () => {
    api.getApprovalState.mockResolvedValue({ state: "none" });
    api.getClassInstance.mockResolvedValue({
      id: 7, date: "2099-10-19", startTime: "09:00", endTime: "10:30", status: "scheduled",
      presences: [], participants: [], maxPlayers: 4, isRecurring: true,
      recurrenceRule: { frequency: "weekly", daysOfWeek: [1, 3] }, recurrenceEnd: "2100-01-31",
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ClassDetailSheet
            event={event} open onClose={() => undefined} players={[]} levels={[]} canManage
            onDelete={() => undefined} onEdit={() => undefined}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );
    fireEvent.click(await screen.findByTestId("class-edit"));
    const chips = [1, 2, 3, 4, 5, 6, 0].map((d) => screen.getByTestId(`class-detail-day-${d}`).textContent);
    expect(chips).toEqual(["S", "T", "Q", "Q", "S", "S", "D"]);
    expect(screen.getByTestId("class-detail-day-3").getAttribute("aria-label")).toBe("Qua");
  });
});

/** classes.edit rule 12: the edit form shows the series' days read-only; weekdays change only by moving an occurrence. */
describe("the weekday chips show the series' days, read-only", () => {
  it("[CLASSES-EDIT-27] the series' days are marked, every chip is disabled, and a save never sends a rule", async () => {
    api.getApprovalState.mockResolvedValue({ state: "none" });
    api.getClassInstance.mockResolvedValue({
      id: 7, date: "2099-10-19", startTime: "09:00", endTime: "10:30", status: "scheduled", name: "Class",
      presences: [], participants: [], maxPlayers: 4, isRecurring: true,
      recurrenceRule: { frequency: "weekly", daysOfWeek: [1, 3] }, recurrenceEnd: "2100-01-31",
    });
    const onEdit = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ClassDetailSheet
            event={event} open onClose={() => undefined} players={[]} levels={[]} canManage
            onDelete={() => undefined} onEdit={onEdit}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );
    fireEvent.click(await screen.findByTestId("class-edit"));
    const pressed = [1, 2, 3, 4, 5, 6, 0].map((d) => screen.getByTestId(`class-detail-day-${d}`).getAttribute("aria-pressed"));
    expect(pressed).toEqual(["true", "false", "true", "false", "false", "false", "false"]);
    for (const d of [1, 2, 3, 4, 5, 6, 0]) expect((screen.getByTestId(`class-detail-day-${d}`) as HTMLButtonElement).disabled).toBe(true);

    // Pressing a chip changes nothing; another edit saves without a rule.
    fireEvent.click(screen.getByTestId("class-detail-day-2"));
    expect(screen.getByTestId("class-detail-day-2").getAttribute("aria-pressed")).toBe("false");
    fireEvent.change(screen.getByTestId("class-edit-name"), { target: { value: "Class renamed" } });
    fireEvent.click(screen.getByTestId("class-edit-save"));
    const future = await screen.findByTestId("class-scope-future").catch(() => null);
    if (future) fireEvent.click(future);
    await vi.waitFor(() => expect(onEdit).toHaveBeenCalled());
    const updates = onEdit.mock.calls[0][1] as Record<string, unknown>;
    expect(updates).toMatchObject({ name: "Class renamed" });
    expect(updates).not.toHaveProperty("recurrenceRule");
  });
});
