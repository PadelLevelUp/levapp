import { describe, it, expect, vi } from "vitest";
import { initApi } from "../client";
import * as classesApi from "./classes";
import type { TokenStorage } from "../storage";
import type { CalendarEvent } from "@levelup/types";

const storage: TokenStorage = {
  getToken: vi.fn(async () => null),
  setToken: vi.fn(async () => {}),
  removeToken: vi.fn(async () => {}),
};

function answer(data: unknown) {
  const client = initApi({ baseURL: "http://api.test", storage });
  client.defaults.adapter = async (config) => ({ data, status: 200, statusText: "", headers: {}, config });
}

/** The route the iOS screen was opened with: the calendar card said 16. */
const fromCard = {
  id: "lesson-5-2026-12-15",
  model: "Lesson",
  originalId: 5,
  type: "class",
  date: "2026-12-15",
  startTime: "09:00",
  endTime: "10:00",
  maxPlayers: 16,
} as CalendarEvent;

describe("getClassInstance capacity (classes.detail-visibility rule 7, PAD-941)", () => {
  it("[CLASSES-DETAIL-VISIBILITY-7] the read's capacity wins over the card that opened the screen", async () => {
    answer({ name: "Monday group", maxPlayers: 12 });
    const instance = await classesApi.getClassInstance(fromCard);
    expect(instance.maxPlayers).toBe(12);
  });

  it("[CLASSES-DETAIL-VISIBILITY-7] a server that sends no capacity still leaves the card's", async () => {
    answer({ name: "Monday group" });
    const instance = await classesApi.getClassInstance(fromCard);
    expect(instance.maxPlayers).toBe(16);
  });
});
