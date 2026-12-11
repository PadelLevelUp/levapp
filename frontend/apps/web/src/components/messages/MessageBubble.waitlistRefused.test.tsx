/**
 * invitations NB7: a yes to the sorry's waiting-list offer that the new engine refuses answers
 * `{action: "refused", code}`. The bubble and the Home card say why, in the class screen's words
 * (`join-refusal-copy`), and the offer keeps its Yes and No: nothing was recorded.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Message } from "@/types";
import { JOIN_REFUSAL_CODES } from "@levelup/config";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));
const api = vi.hoisted(() => ({ respondToWaitingList: vi.fn() }));
vi.mock("@/api/notificationEngine", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  respondToWaitingList: api.respondToWaitingList,
}));
import { MessageBubble } from "./MessageBubble";
import { useAnswerWaitingListOffer } from "@/components/dashboard/coach/useAnswerAsk";
import { toast } from "sonner";

const noop = () => undefined;
function renderOffer() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const message = {
    id: "1", senderId: 2, content: "Queres ficar em lista de espera?", timestamp: "2026-12-08T18:00:00Z",
    messageType: "waiting_list_offer", metadata: { engine: "new", lessonInstanceId: 7 },
  } as unknown as Message;
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <MessageBubble message={message} isMine={false} userId={5} participantName="Coach" onReply={noop} onEdit={noop} onDelete={noop} onReaction={noop} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => { api.respondToWaitingList.mockReset(); vi.mocked(toast.error).mockClear(); });
afterEach(cleanup);

describe("invitations NB7: a refused waiting-list yes", () => {
  it("[NOTIFICATIONS-INVITATIONS-135] a refused yes shows the reason and keeps the offer open", async () => {
    for (const code of [...JOIN_REFUSAL_CODES, "some_new_code"]) {
      api.respondToWaitingList.mockResolvedValue({ action: "refused", code });
      vi.mocked(toast.error).mockClear();
      renderOffer();
      fireEvent.click(screen.getByRole("button", { name: "messages.yes" }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
      const line = code === "some_new_code" ? "calendar.joinRequest.failed" : `calendar.joinRequest.refusal.${code}`;
      expect(toast.error).toHaveBeenCalledWith("calendar.waitingList.failed", { description: line });
      // The toast fires inside the answer's try; the buttons get their labels back only after its finally
      // re-renders (while it runs Yes reads "…"), so wait for them rather than read them at once.
      expect(await screen.findByRole("button", { name: "messages.yes" })).toBeTruthy();
      expect(await screen.findByRole("button", { name: "messages.no" })).toBeTruthy();
      expect(screen.queryByText("messages.waitingListJoined")).toBeNull();
      cleanup();
    }
  });

  it("[CLASSES-JOIN-REQUESTS-64] web shows the same-day line on a refused offer Yes", async () => {
    // classes.join-requests NJ6 (the owner, 10 Dec 2026): the real reason, never the eligibility line.
    api.respondToWaitingList.mockResolvedValue({ action: "refused", code: "same_day_class" });
    renderOffer();
    fireEvent.click(screen.getByRole("button", { name: "messages.yes" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    expect(toast.error).toHaveBeenCalledWith("calendar.waitingList.failed",
      { description: "calendar.joinRequest.refusal.same_day_class" });
    expect(await screen.findByRole("button", { name: "messages.yes" })).toBeTruthy();   // after the re-render, as above
  });

  it("[NOTIFICATIONS-INVITATIONS-135] the Home card's answer shows the same line", async () => {
    api.respondToWaitingList.mockResolvedValue({ action: "refused", code: "already_enrolled" });
    const { result } = renderHook(() => useAnswerWaitingListOffer());
    await act(async () => { await result.current.answer(7, "yes"); });
    expect(toast.error).toHaveBeenCalledWith("calendar.waitingList.failed",
                                             { description: "calendar.joinRequest.refusal.already_enrolled" });
  });
});
