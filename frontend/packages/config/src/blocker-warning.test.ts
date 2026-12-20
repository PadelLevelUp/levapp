import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BLOCK_MARK_SELF_UNDO_MINUTES,
  classesToMarkOf,
  saveAfterWarning,
  warningLineParts,
  warningOfPreview,
} from "./blocker-warning";

const cls = (date: string, time: string, title = "Aula") => ({
  model: "LessonInstance" as const,
  originalId: Number(date.replace(/-/g, "")) + Number(time.slice(0, 2)),
  date,
  title,
  start: `${date}T${time}:00`,
  end: `${date}T${String(Number(time.slice(0, 2)) + 1).padStart(2, "0")}:00:00`,
});

const locales = resolve(dirname(fileURLToPath(import.meta.url)), "../../../src/locales");

describe("calendar.student-blockers rule 27: the warning before a block save", () => {
  it("[CALENDAR-STUDENT-BLOCKERS-40] a preview gives the warning or no question", () => {
    expect(warningOfPreview(undefined)).toEqual({ ask: false });
    expect(warningOfPreview({})).toEqual({ ask: false });
    expect(warningOfPreview({ classesToMark: [] })).toEqual({ ask: false });
    expect(warningOfPreview({ classesToMark: "nope" })).toEqual({ ask: false });

    const one = cls("2026-12-18", "19:00");
    expect(warningOfPreview({ classesToMark: [one] })).toEqual({ ask: true, count: 1, classes: [one] });

    const a = cls("2026-12-18", "19:00", "Quinta");
    const b = cls("2026-12-16", "09:00", "Terça");
    const c = cls("2026-12-16", "18:00", "Terça tarde");
    const warning = warningOfPreview({ classesToMark: [a, b, c, { model: "Other" }] });
    expect(warning).toEqual({ ask: true, count: 3, classes: [b, c, a] });
    expect(classesToMarkOf({ classesToMark: [a, b] }).map((x) => x.title)).toEqual(["Terça", "Quinta"]);

    const parts = warningLineParts(a, "pt-PT");
    expect(parts.time).toBe("19:00");
    expect(parts.title).toBe("Quinta");
    expect(parts.weekday.length).toBeGreaterThan(0);
    expect(parts.date.length).toBeGreaterThan(0);

    for (const lang of ["pt", "en"]) {
      const warningKeys = JSON.parse(readFileSync(resolve(locales, lang, "availability.json"), "utf8")).availability.warning;
      for (const key of ["title", "body_zero", "body_one", "body_other", "item", "confirm", "cancel", "later"]) {
        expect(typeof warningKeys[key], `${lang} availability.warning.${key}`).toBe("string");
      }
      expect(warningKeys.later).toContain("{{minutes}}");
      expect(warningKeys.body_other).toContain("{{count}}");
    }
    expect(BLOCK_MARK_SELF_UNDO_MINUTES).toBe(10);
  });

  it("[CALENDAR-STUDENT-BLOCKERS-40] the save waits for the answer: no class saves at once, No sends nothing", async () => {
    const save = vi.fn(async () => "saved");
    const ask = vi.fn(async () => false);

    expect(await saveAfterWarning(async () => ({ classesToMark: [] }), ask, save)).toEqual({ saved: true, result: "saved" });
    expect(ask).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);

    const two = { classesToMark: [cls("2026-12-18", "19:00"), cls("2026-12-17", "19:00")] };
    expect(await saveAfterWarning(async () => two, ask, save)).toEqual({ saved: false });
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ ask: true, count: 2 }));
    expect(save).toHaveBeenCalledTimes(1);

    ask.mockResolvedValueOnce(true);
    expect(await saveAfterWarning(async () => two, ask, save)).toEqual({ saved: true, result: "saved" });
    expect(save).toHaveBeenCalledTimes(2);

    await expect(saveAfterWarning(async () => Promise.reject(new Error("offline")), ask, save)).rejects.toThrow("offline");
    expect(save).toHaveBeenCalledTimes(2);
  });
});
