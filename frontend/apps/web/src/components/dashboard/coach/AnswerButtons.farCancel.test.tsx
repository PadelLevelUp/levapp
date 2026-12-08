/**
 * PAD-963 (attendance.confirm rule 33): on the student home, a "Não vou" on a class a week or more
 * away asks first, naming the class; the safe button keeps the place. The clock is pinned to the real
 * case's evening (Thursday 26/11/2026 22:14 in Lisbon). `t` returns the key and its values.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key),
    i18n: { language: "pt" },
  }),
}));

import { DeclineButton } from "./AnswerButtons";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(Date.UTC(2026, 10, 26, 22, 14)));
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe("PAD-963 the far Não vou on the web home", () => {
  it("[ATTENDANCE-CONFIRM-49] a far Não vou on the home names the class first", async () => {
    const onDecline = vi.fn();
    render(<DeclineButton busy={false} onDecline={onDecline} classDate="2026-12-04" startTime="09:00" />);
    fireEvent.click(screen.getByTestId("dashboard-decline-open"));

    expect(await screen.findByTestId("far-cancel-title")).toHaveTextContent('dashboard.farCancel.title {"days":8');
    const body = screen.getByTestId("far-cancel-body");
    expect(body).toHaveTextContent('"weekday":"sexta-feira"');
    expect(body).toHaveTextContent('"date":"04/12"');
    expect(body).toHaveTextContent('"time":"09:00"');
    const keep = screen.getByTestId("dashboard-decline-keep");
    expect(keep).toHaveTextContent("dashboard.farCancel.keep");
    await waitFor(() => expect(document.activeElement).toBe(keep));      // the safe button has the focus
    expect(screen.getByTestId("dashboard-decline-confirm")).toHaveTextContent("dashboard.farCancel.confirm");

    fireEvent.click(keep);                                                // keeping the place sends nothing
    expect(onDecline).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("dashboard-decline-open"));
    fireEvent.keyDown(await screen.findByTestId("far-cancel-title"), { key: "Escape" });   // dismissing neither
    expect(onDecline).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("dashboard-decline-open"));
    fireEvent.click(await screen.findByTestId("dashboard-decline-confirm"));
    expect(onDecline).toHaveBeenCalledTimes(1);
  });

  it("[ATTENDANCE-CONFIRM-49] a near class (6 days) keeps today's dialog", async () => {
    render(<DeclineButton busy={false} onDecline={vi.fn()} classDate="2026-12-02" startTime="09:00" />);
    fireEvent.click(screen.getByTestId("dashboard-decline-open"));
    expect(await screen.findByText("dashboard.answer.notGoingTitle")).toBeTruthy();
    expect(screen.queryByTestId("far-cancel-title")).toBeNull();
  });
});
