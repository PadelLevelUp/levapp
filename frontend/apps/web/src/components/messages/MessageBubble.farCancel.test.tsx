/**
 * PAD-963 (attendance.confirm rule 33): the bubble's "Cancelar presença" acts at once on a near class but
 * asks first on a class a week or more away, naming it. Clock pinned to Thursday 26/11/2026 22:14 Lisbon.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Message } from "@/types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key),
    i18n: { language: "pt" },
  }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));
const api = vi.hoisted(() => ({ cancelAttendance: vi.fn() }));
vi.mock("@/api/notificationEngine", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  cancelAttendance: api.cancelAttendance,
}));
import { MessageBubble } from "./MessageBubble";

const noop = () => undefined;
function renderBubble(startsAt: string) {
  const message = {
    id: "1", senderId: 2, content: "Vens à aula?", timestamp: "2026-11-26T18:00:00Z", messageType: "notification_reminder",
    metadata: { lessonInstanceId: 7, responded: true, response: "yes", startsAt },
  } as unknown as Message;
  render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MessageBubble message={message} isMine={false} userId={5} participantName="Coach" onReply={noop} onEdit={noop} onDelete={noop} onReaction={noop} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(Date.UTC(2026, 10, 26, 22, 14)));
  api.cancelAttendance.mockReset().mockResolvedValue({ action: "cancelled" });
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe("PAD-963 the far cancel in the web chat bubble", () => {
  it("[ATTENDANCE-CONFIRM-50] the bubble asks before a far cancel", async () => {
    renderBubble("2026-12-05T10:00:00");
    fireEvent.click(await screen.findByTestId("message-cancel-attendance"));
    expect(api.cancelAttendance).not.toHaveBeenCalled();
    const body = await screen.findByTestId("far-cancel-body");
    expect(body).toHaveTextContent('"days":9');
    expect(body).toHaveTextContent('"date":"05/12"');
    expect(body).toHaveTextContent('"time":"10:00"');
    fireEvent.click(screen.getByTestId("message-cancel-attendance-abort"));
    expect(api.cancelAttendance).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByTestId("message-cancel-attendance"));
    fireEvent.click(await screen.findByTestId("message-cancel-attendance-confirm"));
    await waitFor(() => expect(api.cancelAttendance).toHaveBeenCalledTimes(1));
  });

  it("[ATTENDANCE-CONFIRM-50] a near class still cancels at once", async () => {
    renderBubble("2026-11-28T10:00:00");
    fireEvent.click(await screen.findByTestId("message-cancel-attendance"));
    await waitFor(() => expect(api.cancelAttendance).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("far-cancel-body")).toBeNull();
  });
});
