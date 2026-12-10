/**
 * classes.create rule 8f (CLASSES-CREATE-27): an end at or before the start is refused with a
 * title that names it, on the new-class sheet and the class editor, and a server 400
 * `end_before_start` shows the same reason instead of the generic failure.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const toast = vi.fn();
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
vi.mock("@/api/courts", () => ({ listCurrentClubCourts: () => Promise.resolve([]) }));
vi.mock("@/hooks/useAutoInviteEnabled", () => ({ useAutoInviteEnabled: () => false }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@levelup/api", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  seasonsApi: { getSeason: () => Promise.resolve(null) },
}));
vi.mock("@/api/notificationEngine", () => ({ checkAvailabilityConflicts: () => Promise.resolve([]) }));

import { AddClassSheet } from "./AddClassSheet";
import { endBeforeStartToast, isEndBeforeStartRefusal } from "./endBeforeStart";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => fs.readFileSync(path.join(HERE, rel), "utf8");

beforeAll(() => {
  window.HTMLElement.prototype.hasPointerCapture = () => false;
  window.HTMLElement.prototype.scrollIntoView = () => {};
  class RO { observe() {} unobserve() {} disconnect() {} }
  (window as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
});
beforeEach(() => toast.mockClear());

function renderSheet(onSave = vi.fn()) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AddClassSheet open onClose={() => {}} onSave={onSave} players={[]} levels={[]} existingEvents={[]} />
    </QueryClientProvider>
  );
  return onSave;
}

function type(testId: string, value: string) {
  const field = screen.getByTestId(testId) as HTMLInputElement;
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
}

const TITLE = "calendar.addClass.endBeforeStartTitle";
const LINE = "calendar.addClass.endBeforeStart";

describe("an end before the start is refused with a reason that names it (rule 8f)", () => {
  it("[CLASSES-CREATE-27] the new-class end field refuses 17:00 after 18:00 with the named title and line", async () => {
    const onSave = renderSheet();
    type("add-class-start-time", "18:00");
    type("add-class-end-time", "17:00");
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ variant: "destructive", title: TITLE, description: LINE }));
    expect(onSave).not.toHaveBeenCalled();
  });

  it("[CLASSES-CREATE-27] a missing name still shows the missing-fields title", async () => {
    const onSave = renderSheet();
    fireEvent.click(screen.getByTestId("add-class-create"));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: "calendar.addClass.missingFieldsTitle" }));
    expect(onSave).not.toHaveBeenCalled();
  });

  it("[CLASSES-CREATE-27] the server's 400 end_before_start is read as that refusal, and its toast is the named one", () => {
    const refusal = { response: { status: 400, data: { error: "end_before_start", code: "end_before_start", fields: ["endTime"] } } };
    expect(isEndBeforeStartRefusal(refusal)).toBe(true);
    expect(isEndBeforeStartRefusal({ response: { status: 400, data: { code: "no_season_covers_date" } } })).toBe(false);
    expect(isEndBeforeStartRefusal(new Error("network"))).toBe(false);
    expect(endBeforeStartToast((k: string) => k)).toEqual({ variant: "destructive", title: TITLE, description: LINE });
  });

  it("[CLASSES-CREATE-27] every refusal site uses the named toast, and the add and edit failures map the server's code", () => {
    const sheet = read("AddClassSheet.tsx");
    const editor = read("ClassDetailSheet.tsx");
    const page = read("../../pages/CalendarPage.tsx");
    // No site pairs the end-before-start line with the missing-fields title any more.
    for (const src of [sheet, editor]) {
      expect(src).not.toMatch(/missingFieldsTitle[\s\S]{0,80}endBeforeStart/);
    }
    expect(sheet.match(/endBeforeStartToast\(t\)/g)?.length).toBe(2);
    expect(editor.match(/endBeforeStartToast\(t\)/g)?.length).toBe(2);
    // The add's and the edit's catch both check for the server's refusal before the generic toast.
    expect(page.match(/isEndBeforeStartRefusal\(err\)/g)?.length).toBe(2);
    for (const generic of ["calendar.page.creationFailed", "calendar.page.updateFailed"]) {
      const at = page.indexOf(`t("${generic}")`);
      const catchStart = page.lastIndexOf("} catch (err) {", at);
      expect(page.slice(catchStart, at)).toMatch(/isEndBeforeStartRefusal\(err\)[\s\S]*endBeforeStartToast\(t\)/);
    }
  });

  it("[CLASSES-CREATE-27] the title has its own pt and en text", () => {
    for (const lang of ["pt", "en"]) {
      const cal = JSON.parse(fs.readFileSync(path.join(HERE, `../../../../../src/locales/${lang}/calendar.json`), "utf8")).calendar;
      expect(cal.addClass.endBeforeStartTitle).toBeTruthy();
      expect(cal.addClass.endBeforeStartTitle).not.toBe(cal.addClass.missingFieldsTitle);
    }
  });
});
