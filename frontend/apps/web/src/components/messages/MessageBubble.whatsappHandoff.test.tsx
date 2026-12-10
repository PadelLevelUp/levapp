/**
 * messaging.whatsapp-handoff (PAD-972) on web: the action beside a message and in its menu, the phone field
 * when the student has no usable number, and WhatsApp once one is saved. The real provider and bubble are
 * mounted; the roster is a real query on the coach-players key, so the save's invalidation re-reads it as
 * the messages page does. `t` returns the key. The clock is pinned (January: Lisbon = UTC).
 */
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { queryKeys } from "@levelup/hooks";
import { PHONE_COUNTRY_CODES } from "@levelup/config";
import type { CoachPlayer, Conversation, Message } from "@/types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "pt" } }),
}));
const toast = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), success: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
const players = vi.hoisted(() => ({ editPlayer: vi.fn() }));
vi.mock("@/api/players", async (orig) => ({ ...(await orig<Record<string, unknown>>()), editPlayer: players.editPlayer }));
// Criterion 22: the server names the public web origin; the links start with it.
vi.mock("@levelup/api/src/resources/publicWebOrigin", () => ({ getPublicWebOrigin: async () => "https://levapp.app" }));
const messagesApi = vi.hoisted(() => ({ recordWhatsappOpened: vi.fn() }));
vi.mock("@/api/messages", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  recordWhatsappOpened: messagesApi.recordWhatsappOpened,
}));

import { MessageBubble, formatOpenedAt } from "./MessageBubble";
import { WhatsappHandoffProvider } from "./WhatsappHandoff";

const COACH = 10;
const STUDENT = "20";
const NOW = new Date("2027-01-20T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

/** The coach's text, unanswered for a day: it carries the action (rule 3). */
const asked: Message = { id: "1", senderId: COACH, content: "Olá! Vens amanhã?", timestamp: hoursAgo(25), isRead: true };
/** An earlier text of the coach's: only the latest carries it (rule 3). */
const fresh: Message = { id: "2", senderId: COACH, content: "Já agora…", timestamp: hoursAgo(30), isRead: true };

let rosterRow: CoachPlayer;
let open: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  rosterRow = { id: "5", playerId: "5", userId: STUDENT, name: "Aluno", phone: undefined } as unknown as CoachPlayer;
  // A tab that opened (a blocked one is null: see criterion 19's test).
  open = vi.spyOn(window, "open").mockImplementation(() => ({ opener: window }) as unknown as Window);
  messagesApi.recordWhatsappOpened.mockImplementation(async (id: string) => ({ messageId: Number(id), whatsappOpenedAt: "2027-01-20T12:05:00Z" }));
  players.editPlayer.mockImplementation(async (_p: CoachPlayer, updates: { phone: string }) => {
    rosterRow = { ...rosterRow, phone: updates.phone };
    return rosterRow;
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  open.mockRestore();
});

function Thread({ messages: initial, isCoach, isGroup }: { messages: Message[]; isCoach: boolean; isGroup?: boolean }) {
  // The messages page's roster: the coach-players query (MessagesPage useCoachRoster).
  const { data: roster } = useQuery({ queryKey: queryKeys.coachRoster, queryFn: async () => [rosterRow] });
  // The page's own copy of the thread, as MessagesPage keeps it; a recorded opening lands on it.
  const [messages, setMessages] = React.useState(initial);
  const onRecorded = React.useCallback((id: string, at: string) => {
    setMessages((prev) => prev.map((m) => (String(m.id) === id ? { ...m, whatsappOpenedAt: at } : m)));
  }, []);
  const conversation = { id: 7, participantId: STUDENT, participantName: "Aluno", messages, isGroup } as unknown as Conversation;
  return (
    <WhatsappHandoffProvider conversation={conversation} roster={roster} isCoach={isCoach} now={() => NOW} onRecorded={onRecorded}>
      {messages.map((m) => (
        <MessageBubble key={m.id} message={m} isMine={Number(m.senderId) === COACH} userId={COACH} participantName="Aluno"
          onReply={() => undefined} onEdit={() => undefined} onDelete={() => undefined} onReaction={() => undefined} />
      ))}
    </WhatsappHandoffProvider>
  );
}

async function mount(messages: Message[] = [fresh, asked], isCoach = true, isGroup?: boolean) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <Thread messages={messages} isCoach={isCoach} isGroup={isGroup} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  await waitFor(() => expect(client.getQueryData(queryKeys.coachRoster)).toBeDefined());
  await waitFor(() => expect(client.getQueryData(["public-web-origin"])).toBeDefined());
}

const menuItem = (id: string) => {
  fireEvent.contextMenu(screen.getByTestId(`message-item-${id}`).querySelector("[class*='rounded-2xl']")!);
  return screen.queryByTestId("message-whatsapp");
};
const waOpened = () => {
  expect(open).toHaveBeenCalledTimes(1);
  const [url, target, features] = open.mock.calls[0] as [string, string, string | undefined];
  // Criterion 19: no feature string, so a blocked tab reads as null; the opener is cut by hand instead.
  expect(features).toBeUndefined();
  return { url: new URL(url), target };
};

describe("the WhatsApp action on web", () => {
  it("[MESSAGING-WHATSAPP-HANDOFF-10] hover button and menu item on web", async () => {
    rosterRow.phone = "912 345 678";
    await mount();
    // The message that carries it: a button beside it (shown on hover) and the menu's item.
    const button = await screen.findByTestId("message-whatsapp-1");
    expect(button).toHaveAttribute("aria-label", "messages.whatsapp.action");
    expect(button.className).toMatch(/group-hover:opacity-100/);
    expect(menuItem("1")).not.toBeNull();
    fireEvent.click(screen.getByTestId("message-whatsapp"));
    const { url, target } = waOpened();
    expect(target).toBe("_blank");
    expect(`${url.origin}${url.pathname}`).toBe("https://wa.me/351912345678");
    expect(url.searchParams.get("text")).toBe("Olá! Vens amanhã?\n\nmessages.whatsapp.introApp https://levapp.app");
    // The hover button does the same.
    fireEvent.click(screen.getByTestId("message-whatsapp-1"));
    expect(open).toHaveBeenCalledTimes(2);
    // A message that does not carry it shows neither.
    expect(screen.queryByTestId("message-whatsapp-2")).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    cleanup();
    await mount();
    expect(menuItem("2")).toBeNull();
    // A student viewing the same conversation: nothing.
    cleanup();
    await mount([fresh, asked], false);
    expect(screen.queryByTestId("message-whatsapp-1")).toBeNull();
    expect(menuItem("1")).toBeNull();
  });

  it("[MESSAGING-WHATSAPP-HANDOFF-8] no number leads to the phone field, then to WhatsApp", async () => {
    await mount();
    fireEvent.click(await screen.findByTestId("message-whatsapp-1"));
    // The phone field opens; WhatsApp does not.
    const dialog = await screen.findByTestId("whatsapp-phone-dialog");
    expect(open).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByTestId("whatsapp-phone-number"), { target: { value: "912 345 678" } });
    fireEvent.click(within(dialog).getByTestId("whatsapp-phone-save"));
    await waitFor(() => expect(screen.queryByTestId("whatsapp-phone-dialog")).toBeNull());
    expect(players.editPlayer).toHaveBeenCalledWith(expect.objectContaining({ userId: STUDENT }), { userId: STUDENT, phone: "+351 912 345 678" });
    // The roster is read again: the same action on the same message now opens WhatsApp, no reload by hand.
    await waitFor(async () => {
      fireEvent.click(screen.getByTestId("message-whatsapp-1"));
      expect(open).toHaveBeenCalled();
    });
    expect(`${waOpened().url.origin}${waOpened().url.pathname}`).toBe("https://wa.me/351912345678");
    // An unusable number never opens WhatsApp either: it leads to the field.
    cleanup();
    open.mockClear();
    rosterRow.phone = "12345";
    await mount();
    fireEvent.click(await screen.findByTestId("message-whatsapp-1"));
    expect(await screen.findByTestId("whatsapp-phone-dialog")).toBeInTheDocument();
    expect(open).not.toHaveBeenCalled();
  });

  it("[MESSAGING-WHATSAPP-HANDOFF-13] the phone field offers the country list and saves with the code", async () => {
    await mount();
    fireEvent.click(await screen.findByTestId("message-whatsapp-1"));
    let dialog = await screen.findByTestId("whatsapp-phone-dialog");
    const code = within(dialog).getByTestId("whatsapp-phone-code") as HTMLSelectElement;
    // Every listed code with its country's name; the default chosen for a number with no code.
    expect([...code.options].map((o) => o.value)).toEqual([...PHONE_COUNTRY_CODES]);
    expect(code.options[0].textContent).toBe("Portugal +351");
    expect([...code.options].find((o) => o.value === "34")!.textContent).toBe("Espanha +34");
    expect(code.value).toBe("351");
    // Pick Spain, type, save: stored with that code in front.
    fireEvent.change(code, { target: { value: "34" } });
    fireEvent.change(within(dialog).getByTestId("whatsapp-phone-number"), { target: { value: "612 345 678" } });
    fireEvent.click(within(dialog).getByTestId("whatsapp-phone-save"));
    await waitFor(() => expect(players.editPlayer).toHaveBeenCalledTimes(1));
    expect(players.editPlayer.mock.calls[0][1]).toEqual({ userId: STUDENT, phone: "+34 612 345 678" });
    await waitFor(() => expect(screen.queryByTestId("whatsapp-phone-dialog")).toBeNull());

    // A stored number with a listed code opens with it chosen and the rest in the box.
    cleanup();
    rosterRow.phone = "+44 7700"; // listed code, too short to use: the field opens
    await mount();
    fireEvent.click(await screen.findByTestId("message-whatsapp-1"));
    dialog = await screen.findByTestId("whatsapp-phone-dialog");
    expect((within(dialog).getByTestId("whatsapp-phone-code") as HTMLSelectElement).value).toBe("44");
    expect((within(dialog).getByTestId("whatsapp-phone-number") as HTMLInputElement).value).toBe("7700");
    // An unusable number cannot be saved, and says why.
    expect(within(dialog).getByTestId("whatsapp-phone-unusable")).toBeInTheDocument();
    expect(within(dialog).getByTestId("whatsapp-phone-save")).toBeDisabled();

    // A stored number with an unlisted code opens whole in the box with no code chosen; unchanged, it saves as it was.
    cleanup();
    players.editPlayer.mockClear();
    rosterRow.phone = "+86 13"; // unlisted, too short: the field opens
    await mount();
    fireEvent.click(await screen.findByTestId("message-whatsapp-1"));
    dialog = await screen.findByTestId("whatsapp-phone-dialog");
    expect((within(dialog).getByTestId("whatsapp-phone-code") as HTMLSelectElement).value).toBe("");
    expect((within(dialog).getByTestId("whatsapp-phone-number") as HTMLInputElement).value).toBe("+86 13");
    fireEvent.change(within(dialog).getByTestId("whatsapp-phone-number"), { target: { value: "+86 131 2345 6789" } });
    fireEvent.click(within(dialog).getByTestId("whatsapp-phone-save"));
    await waitFor(() => expect(players.editPlayer).toHaveBeenCalledTimes(1));
    expect(players.editPlayer.mock.calls[0][1]).toEqual({ userId: STUDENT, phone: "+86 131 2345 6789" });
  });

  it("[MESSAGING-WHATSAPP-HANDOFF-13] a failed save keeps the field open with the typed number and says so", async () => {
    players.editPlayer.mockRejectedValueOnce(new Error("down"));
    await mount();
    fireEvent.click(await screen.findByTestId("message-whatsapp-1"));
    const dialog = await screen.findByTestId("whatsapp-phone-dialog");
    fireEvent.change(within(dialog).getByTestId("whatsapp-phone-number"), { target: { value: "912 345 678" } });
    await act(async () => {
      fireEvent.click(within(dialog).getByTestId("whatsapp-phone-save"));
    });
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("messages.whatsapp.saveFailed"));
    expect(screen.getByTestId("whatsapp-phone-dialog")).toBeInTheDocument();
    expect((screen.getByTestId("whatsapp-phone-number") as HTMLInputElement).value).toBe("912 345 678");
    expect(screen.getByTestId("whatsapp-phone-save")).not.toBeDisabled();
    expect(open).not.toHaveBeenCalled();
  });
});

describe("the record of opening on web", () => {
  it("[MESSAGING-WHATSAPP-HANDOFF-11] opening WhatsApp records it and the coach's bubble says so", async () => {
    rosterRow.phone = "912 345 678";
    await mount();
    expect(screen.queryByTestId("message-whatsapp-opened-1")).toBeNull();
    fireEvent.click(await screen.findByTestId("message-whatsapp-1"));
    expect(open).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(messagesApi.recordWhatsappOpened).toHaveBeenCalledWith("1"));
    // The line appears on that message only, from the recorded time, without a reload.
    const line = await screen.findByTestId("message-whatsapp-opened-1");
    expect(line).toHaveTextContent("messages.whatsapp.opened");
    expect(screen.queryByTestId("message-whatsapp-opened-2")).toBeNull();
    // A reload: the server's field draws the same line.
    cleanup();
    await mount([fresh, { ...asked, whatsappOpenedAt: "2027-01-20T12:05:00Z" }]);
    expect(screen.getByTestId("message-whatsapp-opened-1")).toBeInTheDocument();
    // A student's payload carries no field: nothing.
    cleanup();
    await mount([fresh, asked], false);
    expect(screen.queryByTestId("message-whatsapp-opened-1")).toBeNull();
    // An opening on another day than today shows its short date with the time; today's, the time alone.
    const today = new Date(2027, 0, 20, 18, 0);
    expect(formatOpenedAt(new Date(2027, 0, 20, 9, 5).toISOString(), today)).not.toMatch(/\d{2}[/.-]\d{2}/);
    expect(formatOpenedAt(new Date(2027, 0, 18, 9, 5).toISOString(), today)).toMatch(/18[/.-]01|01[/.-]18/);
  });

  it("[MESSAGING-WHATSAPP-HANDOFF-20] a group conversation shows no action", async () => {
    rosterRow.phone = "912 345 678";
    // The first other participant is this coach's student, but the conversation is a group.
    await mount([fresh, asked], true, true);
    expect(screen.queryByTestId("message-whatsapp-1")).toBeNull();
    expect(menuItem("1")).toBeNull();
    // The same thread one-to-one carries it (the control).
    fireEvent.keyDown(document, { key: "Escape" });
    cleanup();
    await mount([fresh, asked], true, false);
    expect(await screen.findByTestId("message-whatsapp-1")).toBeInTheDocument();
  });

  it("[MESSAGING-WHATSAPP-HANDOFF-19] a blocked tab records nothing", async () => {
    // The phone saved from the action: no opening, no record.
    await mount();
    fireEvent.click(await screen.findByTestId("message-whatsapp-1"));
    const dialog = await screen.findByTestId("whatsapp-phone-dialog");
    fireEvent.change(within(dialog).getByTestId("whatsapp-phone-number"), { target: { value: "912 345 678" } });
    fireEvent.click(within(dialog).getByTestId("whatsapp-phone-save"));
    await waitFor(() => expect(screen.queryByTestId("whatsapp-phone-dialog")).toBeNull());
    expect(messagesApi.recordWhatsappOpened).not.toHaveBeenCalled();
    // The browser blocks the new tab (window.open answers null): not recorded, and the coach is told.
    cleanup();
    open.mockReturnValue(null);
    rosterRow.phone = "912 345 678";
    await mount();
    fireEvent.click(await screen.findByTestId("message-whatsapp-1"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("messages.whatsapp.openFailed"));
    expect(messagesApi.recordWhatsappOpened).not.toHaveBeenCalled();
    expect(screen.queryByTestId("message-whatsapp-opened-1")).toBeNull();
    // A tab that opened has its link back to this page cut.
    cleanup();
    const tab = { opener: window } as unknown as Window;
    open.mockReturnValue(tab);
    await mount();
    fireEvent.click(await screen.findByTestId("message-whatsapp-1"));
    await waitFor(() => expect(messagesApi.recordWhatsappOpened).toHaveBeenCalledWith("1"));
    expect(tab.opener).toBeNull();
  });
});
