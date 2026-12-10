/**
 * PAD-936 (notifications.push-actions rule 12), the page's half: the service worker hands the page
 * `{messageId, conversationId, action}`; the page opens that conversation and the message's own bubble
 * answers once, through its own call with `messageId` added, with its own session. A stale reply shows
 * no error, a failed post shows the bubble's error toast and is not retried, a signed-out page drops it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Message } from "@/types";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));
const auth = vi.hoisted(() => ({ isAuthenticated: true, loading: false }));
vi.mock("@/auth/AuthContext", () => ({ useAuth: () => auth }));
const api = vi.hoisted(() => ({
  respondToReminder: vi.fn(),
  respondToWaitingList: vi.fn(),
  respondToNotification: vi.fn(),
  respondToEngineInvitation: vi.fn(),
}));
vi.mock("@/api/notificationEngine", async (orig) => ({ ...(await orig<Record<string, unknown>>()), ...api }));

import { MessageBubble } from "@/components/messages/MessageBubble";
import { PushActionBridge } from "@/components/messages/PushActionBridge";
import { resetPushActionsForTests } from "@/lib/pushActions";
import { toast } from "sonner";

const FUTURE = new Date(Date.now() + 3 * 86_400_000).toISOString();
const MESSAGES: Record<string, Message> = {
  reminder: {
    id: "900", senderId: 2, content: "Vens à aula?", timestamp: "2026-12-10T18:00:00Z",
    messageType: "notification_reminder", metadata: { lessonInstanceId: 7, reminderNumber: 1, startsAt: FUTURE },
  } as unknown as Message,
  waitingList: {
    id: "900", senderId: 2, content: "Queres a vaga?", timestamp: "2026-12-10T18:00:00Z",
    messageType: "waiting_list_offer", metadata: { lessonInstanceId: 7, startsAt: FUTURE },
  } as unknown as Message,
  inviteOld: {
    id: "900", senderId: 2, content: "Vens?", timestamp: "2026-12-10T18:00:00Z",
    messageType: "notification_invite", metadata: { notificationEventId: 11, lessonInstanceId: 7, startsAt: FUTURE },
  } as unknown as Message,
  inviteNew: {
    id: "900", senderId: 2, content: "Vens?", timestamp: "2026-12-10T18:00:00Z",
    messageType: "notification_invite",
    metadata: { engine: "new", invitationId: 41, lessonInstanceId: 7, kind: "invite", state: "open", startsAt: FUTURE },
  } as unknown as Message,
};

// A fake `navigator.serviceWorker`: the page listens on it and asks the active worker.
let sw: EventTarget & { ready: Promise<{ active: { postMessage: ReturnType<typeof vi.fn> } }> };
let ask: ReturnType<typeof vi.fn>;
function installWorker() {
  ask = vi.fn();
  const target = new EventTarget() as typeof sw;
  target.ready = Promise.resolve({ active: { postMessage: ask } });
  sw = target;
  Object.defineProperty(navigator, "serviceWorker", { value: sw, configurable: true });
}
function hand(action: "yes" | "no" = "yes") {
  act(() => {
    sw.dispatchEvent(Object.assign(new Event("message"), {
      data: { type: "push-action", messageId: 900, conversationId: 40, action },
    }));
  });
}

function Where() {
  const loc = useLocation();
  return <div data-testid="where">{loc.pathname + loc.search}</div>;
}
const noop = () => undefined;
function renderPage(message: Message) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <QueryClientProvider client={client}>
        <PushActionBridge />
        <Where />
        <Routes>
          <Route path="/" element={<div />} />
          <Route path="/messages/:id" element={
            <MessageBubble message={message} isMine={false} userId={5} participantName="Coach"
                           onReply={noop} onEdit={noop} onDelete={noop} onReaction={noop} />
          } />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.info).mockClear();
  auth.isAuthenticated = true;
  auth.loading = false;
  sessionStorage.clear();
  resetPushActionsForTests();
  installWorker();
});
afterEach(cleanup);

describe("web push buttons, the page", () => {
  it("[NOTIFICATIONS-PUSH-ACTIONS-12] the page opens the conversation and answers through the bubble's own call", async () => {
    const cases: [keyof typeof MESSAGES, () => void][] = [
      ["reminder", () => expect(api.respondToReminder).toHaveBeenCalledWith(7, "yes", { messageId: 900 })],
      ["waitingList", () => expect(api.respondToWaitingList).toHaveBeenCalledWith(7, "yes", { messageId: 900 })],
      ["inviteOld", () => expect(api.respondToNotification).toHaveBeenCalledWith(11, "yes", { messageId: 900 })],
      ["inviteNew", () => expect(api.respondToEngineInvitation).toHaveBeenCalledWith({ invitationId: 41, action: "yes", messageId: 900 })],
    ];
    api.respondToReminder.mockResolvedValue({ action: "confirmed" });
    api.respondToWaitingList.mockResolvedValue({ action: "added_to_waiting_list" });
    api.respondToNotification.mockResolvedValue({ action: "confirmed" });
    api.respondToEngineInvitation.mockResolvedValue({ action: "confirmed" });
    for (const [kind, called] of cases) {
      sessionStorage.clear();
      resetPushActionsForTests();
      installWorker();
      renderPage(MESSAGES[kind]);
      await waitFor(() => expect(ask).toHaveBeenCalledWith({ type: "push-action-pending?" }));
      hand("yes");
      await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/messages/40?message=900"));
      await waitFor(called);
      expect(toast.error).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("[NOTIFICATIONS-PUSH-ACTIONS-17] a web button is posted at most once", async () => {
    api.respondToWaitingList.mockResolvedValue({ action: "added_to_waiting_list" });
    renderPage(MESSAGES.waitingList);
    hand("yes");
    await waitFor(() => expect(api.respondToWaitingList).toHaveBeenCalledTimes(1));
    // The same action handed over again (a second tab, a second ask) posts nothing.
    hand("yes");
    await new Promise((r) => setTimeout(r, 20));
    expect(api.respondToWaitingList).toHaveBeenCalledTimes(1);
    // A reload: the page and its bubble mount again; the action is not posted again.
    cleanup();
    resetPushActionsForTests({ keepHandled: true });
    installWorker();
    renderPage(MESSAGES.waitingList);
    hand("yes");
    await new Promise((r) => setTimeout(r, 20));
    expect(api.respondToWaitingList).toHaveBeenCalledTimes(1);
    // The page asks the worker once per load.
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("[NOTIFICATIONS-PUSH-ACTIONS-18] a stale, failed or signed-out web answer changes nothing by itself", async () => {
    // Stale: the message as it stands, no error.
    api.respondToReminder.mockResolvedValue({ action: "stale", messageId: 900, message: {} });
    renderPage(MESSAGES.reminder);
    hand("yes");
    await waitFor(() => expect(api.respondToReminder).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
    cleanup();

    // Failed: the bubble's error toast, its buttons live, no retry.
    sessionStorage.clear();
    resetPushActionsForTests();
    installWorker();
    api.respondToWaitingList.mockRejectedValue(new Error("Network Error"));
    renderPage(MESSAGES.waitingList);
    hand("yes");
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("messages.somethingWentWrong"));
    await new Promise((r) => setTimeout(r, 50));
    expect(api.respondToWaitingList).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "messages.yes" })).toBeTruthy();
    cleanup();

    // Signed out: nothing asked, nothing posted, then or after signing in.
    sessionStorage.clear();
    resetPushActionsForTests();
    installWorker();
    api.respondToWaitingList.mockReset();
    auth.isAuthenticated = false;
    const page = renderPage(MESSAGES.waitingList);
    hand("yes");
    await new Promise((r) => setTimeout(r, 20));
    auth.isAuthenticated = true;
    page.rerender(<div />);
    cleanup();
    renderPage(MESSAGES.waitingList);
    await new Promise((r) => setTimeout(r, 20));
    expect(api.respondToWaitingList).not.toHaveBeenCalled();
  });

  it("[NOTIFICATIONS-PUSH-ACTIONS-19] the page's pending answer expires and a sign-out clears it", async () => {
    api.respondToWaitingList.mockResolvedValue({ action: "added_to_waiting_list" });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const bridgeOnly = () => (
      <MemoryRouter initialEntries={["/"]}>
        <PushActionBridge />
      </MemoryRouter>
    );
    const bubbleOnly = () => render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <MessageBubble message={MESSAGES.waitingList} isMine={false} userId={5} participantName="Coach"
                         onReply={noop} onEdit={noop} onDelete={noop} onReaction={noop} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    const now = vi.spyOn(Date, "now");
    try {
      // Late: handed over, but its bubble mounts a minute later (the messages failed to load first).
      now.mockReturnValue(5_000_000);
      render(bridgeOnly());
      hand("yes");
      now.mockReturnValue(5_060_000);
      bubbleOnly();
      await new Promise((r) => setTimeout(r, 20));
      expect(api.respondToWaitingList).not.toHaveBeenCalled();
      cleanup();

      // Sign-out: handed over, the person signs out and back in, then the bubble mounts.
      sessionStorage.clear();
      resetPushActionsForTests();
      installWorker();
      now.mockReturnValue(7_000_000);
      const page = render(bridgeOnly());
      hand("yes");
      auth.isAuthenticated = false;
      page.rerender(bridgeOnly());
      auth.isAuthenticated = true;
      page.rerender(bridgeOnly());
      bubbleOnly();
      await new Promise((r) => setTimeout(r, 20));
      expect(api.respondToWaitingList).not.toHaveBeenCalled();
    } finally {
      now.mockRestore();
    }
  });
});
