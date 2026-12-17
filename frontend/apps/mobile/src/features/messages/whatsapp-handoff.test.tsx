/**
 * messaging.whatsapp-handoff (PAD-972) on iOS: the long-press menu's "Enviar por WhatsApp" and the small mark
 * beside the time, the phone field when the student has no usable number (the dialog over the conversation),
 * and WhatsApp once a number is saved. The real provider, bubble and menu are mounted; the roster is the
 * shared `useCoachRoster` over a mocked players API, so the save's invalidation re-reads it as the screen
 * does. `t` returns the key. The clock is pinned (January: Lisbon = UTC).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { act } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { queryKeys } from "@levelup/hooks";
import { PHONE_COUNTRY_CODES } from "@levelup/config";
import type { CoachPlayer, Message } from "@levelup/types";
import { renderNative } from "@/test/render-native";
import { Keyboard, __emitKeyboardEvent } from "@/test/mocks/react-native";

const linking = vi.hoisted(() => ({ openURL: vi.fn(async (_url: string) => true) }));
vi.mock("react-native", async (orig) => ({ ...(await orig<object>()), Linking: linking }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "pt" } }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@expo/vector-icons", async () => {
  const { View } = await import("react-native");
  return { Ionicons: (p: { testID?: string; name: string; accessibilityLabel?: string }) =>
    React.createElement(View, { testID: p.testID, accessibilityLabel: p.accessibilityLabel, icon: p.name } as object) };
});
vi.mock("@/lib/haptics", () => ({ lightImpact: () => {} }));
vi.mock("@/lib/android-back", () => ({ useAndroidBack: () => {} }));
vi.mock("@rn-primitives/portal", () => ({ Portal: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("react-native-gesture-handler", () => {
  const chain: unknown = new Proxy({}, { get: () => () => chain });
  return {
    Gesture: { Pan: () => chain, LongPress: () => chain, Race: () => chain },
    GestureDetector: ({ children }: { children: React.ReactNode }) => children,
  };
});
vi.mock("react-native-reanimated", async () => {
  const { View } = await import("react-native");
  return {
    default: { View },
    useSharedValue: (v: unknown) => ({ value: v }),
    useAnimatedStyle: (f: () => unknown) => f(),
    withSpring: (v: unknown) => v,
    withTiming: (v: unknown) => v,
    interpolate: (v: number) => v,
    Extrapolation: { CLAMP: "clamp", EXTEND: "extend", IDENTITY: "identity" },
    FadeIn: { duration: () => undefined },
    FadeOut: { duration: () => undefined },
    Layout: { duration: () => undefined },
    runOnJS: (f: (...a: unknown[]) => unknown) => f,
  };
});
vi.mock("@/features/notifications/replacement-approval-card", () => ({ ReplacementApprovalCard: () => null }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/components/ui/toast", () => ({ toast }));
vi.mock("@/components/ui/button", async () => {
  const { Pressable } = await import("react-native");
  return { Button: (p: Record<string, unknown>) => React.createElement(Pressable, p) };
});
vi.mock("@/components/ui/dialog", async () => {
  const { View } = await import("react-native");
  const pass = (p: { children?: React.ReactNode; testID?: string }) => React.createElement(View, { testID: p.testID }, p.children);
  return {
    Dialog: (p: { open: boolean; children?: React.ReactNode }) => (p.open ? React.createElement(View, null, p.children) : null),
    // Keeps `innerPortalHost`: a Select inside the dialog must render there (B-295).
    DialogContent: (p: { children?: React.ReactNode; testID?: string; innerPortalHost?: string }) =>
      React.createElement(View, { testID: p.testID, innerPortalHost: p.innerPortalHost } as object, p.children),
    DialogDescription: pass, DialogFooter: pass, DialogHeader: pass, DialogTitle: pass,
  };
});
// The country list: each option a pressable (the real Select renders through the root PortalHost).
vi.mock("@/components/ui/select", async () => {
  const { Pressable, View, Text } = await import("react-native");
  type Opt = { value: string; label: string } | undefined;
  const Ctx = React.createContext<{ value?: Opt; onValueChange?: (o: Opt) => void }>({});
  return {
    Select: ({ value, onValueChange, children }: { value?: Opt; onValueChange?: (o: Opt) => void; children: React.ReactNode }) =>
      React.createElement(Ctx.Provider, { value: { value, onValueChange } }, children),
    SelectTrigger: ({ testID, children }: { testID?: string; children: React.ReactNode }) => {
      const ctx = React.useContext(Ctx);
      return React.createElement(View, { testID, accessibilityHint: ctx.value?.value ?? "" }, children);
    },
    SelectValue: () => null,
    SelectContent: ({ children, portalHost }: { children: React.ReactNode; portalHost?: string }) =>
      React.createElement(View, { testID: "select-content", portalHost } as object, children),
    SelectItem: ({ testID, value, label }: { testID?: string; value: string; label: string }) => {
      const ctx = React.useContext(Ctx);
      return React.createElement(Pressable, { testID, onPress: () => ctx.onValueChange?.({ value, label }) },
        React.createElement(Text, null, label));
    },
  };
});
const playersApi = vi.hoisted(() => ({ getCoachPlayers: vi.fn(), editPlayer: vi.fn() }));
vi.mock("@levelup/api/src/resources/players", async (orig) => ({ ...(await orig<object>()), ...playersApi }));
// Criterion 22: the server names the public web origin; the links start with it.
vi.mock("@levelup/api/src/resources/publicWebOrigin", () => ({ getPublicWebOrigin: async () => "https://levapp.app" }));
const messagesApi = vi.hoisted(() => ({ recordWhatsappOpened: vi.fn() }));
vi.mock("@levelup/api/src/resources/messages", async (orig) => ({ ...(await orig<object>()), ...messagesApi }));

import { MessageBubble } from "./components/message-bubble";
import { MessageContextMenu } from "./components/message-context-menu";
import { WhatsappHandoffProvider } from "./whatsapp-handoff";
import { formatOpenedAt } from "./utils";

const COACH = 10;
const STUDENT = "20";
const NOW = new Date("2027-01-20T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const asked = { id: "1", senderId: COACH, content: "Olá! Vens amanhã?", timestamp: hoursAgo(25), isRead: true } as unknown as Message;
// An earlier text of the coach's: only the latest carries the action (rule 3).
const fresh = { id: "2", senderId: COACH, content: "Já agora…", timestamp: hoursAgo(30), isRead: true } as unknown as Message;

let rosterRow: CoachPlayer;
beforeEach(() => {
  vi.clearAllMocks();
  rosterRow = { id: "5", playerId: "5", userId: STUDENT, name: "Aluno" } as unknown as CoachPlayer;
  playersApi.getCoachPlayers.mockImplementation(async () => [rosterRow]);
  messagesApi.recordWhatsappOpened.mockImplementation(async (id: string) => ({ messageId: Number(id), whatsappOpenedAt: "2027-01-20T12:05:00Z" }));
  playersApi.editPlayer.mockImplementation(async (_p: CoachPlayer, updates: { phone: string }) => {
    rosterRow = { ...rosterRow, phone: updates.phone };
    return rosterRow;
  });
});
afterEach(() => {
  (Keyboard as unknown as { dismiss?: () => void }).dismiss = () => undefined;
});

/** The screen's menu, opened on a message (what the long press does). */
function MenuOn({ message }: { message: Message | null }) {
  return message ? (
    <MessageContextMenu anchor={{ x: 10, y: 10 }} isMine onClose={() => undefined} onReport={() => undefined}
      onReaction={() => undefined} message={message} />
  ) : null;
}

async function mount(opts: { isCoach?: boolean; menuOn?: Message | null; messages?: Message[]; client?: QueryClient; isGroup?: boolean } = {}) {
  const { isCoach = true, menuOn = null, messages = [fresh, asked] } = opts;
  const client = opts.client ?? new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } });
  const n = await renderNative(
    <QueryClientProvider client={client}>
      <WhatsappHandoffProvider isCoach={isCoach} conversationId="7" isGroup={opts.isGroup} participantId={STUDENT} participantName="Aluno" messages={messages} now={() => NOW}>
        {messages.map((m) => (
          <MessageBubble key={m.id} message={m} own={Number(m.senderId) === COACH} userId={COACH} participantName="Aluno" />
        ))}
        <MenuOn message={menuOn} />
      </WhatsappHandoffProvider>
    </QueryClientProvider>,
  );
  await n.flush();
  await n.flush();
  return n;
}

const opened = () => {
  expect(linking.openURL).toHaveBeenCalledTimes(1);
  return new URL(linking.openURL.mock.calls[0][0] as string);
};

describe("the WhatsApp action on iOS", () => {
  it("[MESSAGING-WHATSAPP-HANDOFF-10] menu item and mark on iOS", async () => {
    rosterRow.phone = "912 345 678";
    let n = await mount({ menuOn: asked });
    // The message that carries it: the mark beside its time, and the long-press menu's item.
    expect(n.queryByTestId("message-whatsapp-mark-1")).not.toBeNull();
    expect(n.byTestId("message-whatsapp-mark-1").props.icon).toBe("logo-whatsapp");
    expect(n.byTestId("message-whatsapp-mark-1").props.accessibilityLabel).toBe("messages.whatsapp.mark");
    await n.press("message-whatsapp");
    const url = opened();
    expect(`${url.origin}${url.pathname}`).toBe("https://wa.me/351912345678");
    expect(url.searchParams.get("text")).toBe("Olá! Vens amanhã?\n\nmessages.whatsapp.introApp https://levapp.app");
    // A message that does not carry it shows neither.
    expect(n.queryByTestId("message-whatsapp-mark-2")).toBeNull();
    act(() => n.root.unmount());
    n = await mount({ menuOn: fresh });
    expect(n.queryByTestId("message-whatsapp")).toBeNull();
    // A student viewing: nothing.
    act(() => n.root.unmount());
    n = await mount({ isCoach: false, menuOn: asked });
    expect(n.queryByTestId("message-whatsapp-mark-1")).toBeNull();
    expect(n.queryByTestId("message-whatsapp")).toBeNull();
    // The screen mounts the provider around the thread and hands the menu the pressed message.
    const screen = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../app/conversation/[id].tsx"), "utf8");
    expect(screen).toMatch(/<WhatsappHandoffProvider\s+isCoach=\{isCoach\}\s+conversationId=\{conversationId\}\s+isGroup=\{conversation\?\.isGroup === true\}\s+fallbackOrigin=\{WEB_APP_URL\}\s+participantId=\{participantId\}/);
    expect(screen).toMatch(/<MessageContextMenu[\s\S]{0,1200}message=\{contextMenu\.message\}/);
  });

  it("[MESSAGING-WHATSAPP-HANDOFF-8] no number leads to the phone field, then to WhatsApp", async () => {
    const n = await mount({ menuOn: asked });
    // No phone: the item is there, and it opens the phone field, not WhatsApp.
    await n.press("message-whatsapp");
    expect(n.queryByTestId("whatsapp-phone-dialog")).not.toBeNull();
    expect(linking.openURL).not.toHaveBeenCalled();
    await n.changeText("whatsapp-phone-number", "912 345 678");
    await n.press("whatsapp-phone-save");
    await n.flush();
    await n.flush();
    expect(playersApi.editPlayer).toHaveBeenCalledWith(expect.objectContaining({ userId: STUDENT }), { userId: STUDENT, phone: "+351 912 345 678" });
    expect(n.queryByTestId("whatsapp-phone-dialog")).toBeNull();
    // The roster is read again; the same action on the same message now opens WhatsApp.
    expect(playersApi.getCoachPlayers.mock.calls.length).toBeGreaterThanOrEqual(2);
    await n.press("message-whatsapp");
    expect(`${opened().origin}${opened().pathname}`).toBe("https://wa.me/351912345678");
  });

  it("[MESSAGING-WHATSAPP-HANDOFF-13] the phone field offers the country list and saves with the code", async () => {
    let n = await mount({ menuOn: asked });
    await n.press("message-whatsapp");
    // Every listed code with its country's name; the default chosen for a number with no code.
    for (const code of PHONE_COUNTRY_CODES) expect(n.queryByTestId(`whatsapp-phone-code-option-${code}`)).not.toBeNull();
    const label = (code: string) => n.byTestId(`whatsapp-phone-code-option-${code}`).children.map((c) => (typeof c === "string" ? c : c.props.children)).join("");
    expect(label("351")).toBe("Portugal +351");
    expect(label("34")).toBe("Espanha +34");
    expect(n.byTestId("whatsapp-phone-code").props.accessibilityHint).toBe("351");
    // The list opens above the dialog, not behind it: it renders into the dialog's own portal host
    // (B-295; simulator look 10 Dec: through the root host the countries sat under the panel).
    const host = n.byTestId("whatsapp-phone-dialog").props.innerPortalHost;
    expect(host).toBeTruthy();
    expect(n.byTestId("select-content").props.portalHost).toBe(host);
    // Pick Spain, type, save: stored with that code in front.
    await n.press("whatsapp-phone-code-option-34");
    await n.changeText("whatsapp-phone-number", "612 345 678");
    await n.press("whatsapp-phone-save");
    await n.flush();
    expect(playersApi.editPlayer.mock.calls[0][1]).toEqual({ userId: STUDENT, phone: "+34 612 345 678" });

    // A stored number with a listed code opens with it chosen and the rest in the box; unusable cannot save.
    act(() => n.root.unmount());
    rosterRow = { ...rosterRow, phone: "+44 7700" };
    n = await mount({ menuOn: asked });
    await n.press("message-whatsapp");
    expect(n.byTestId("whatsapp-phone-code").props.accessibilityHint).toBe("44");
    expect(n.byTestId("whatsapp-phone-number").props.value).toBe("7700");
    expect(n.queryByTestId("whatsapp-phone-unusable")).not.toBeNull();
    expect(n.byTestId("whatsapp-phone-save").props.disabled).toBe(true);

    // An unlisted code: no code chosen, the whole number in the box; saved as typed.
    act(() => n.root.unmount());
    playersApi.editPlayer.mockClear();
    rosterRow = { ...rosterRow, phone: "+86 13" };
    n = await mount({ menuOn: asked });
    await n.press("message-whatsapp");
    expect(n.byTestId("whatsapp-phone-code").props.accessibilityHint).toBe("");
    expect(n.byTestId("whatsapp-phone-number").props.value).toBe("+86 13");
    await n.changeText("whatsapp-phone-number", "+86 131 2345 6789");
    await n.press("whatsapp-phone-save");
    await n.flush();
    expect(playersApi.editPlayer.mock.calls[0][1]).toEqual({ userId: STUDENT, phone: "+86 131 2345 6789" });
  });

  it("[MESSAGING-WHATSAPP-HANDOFF-13] a failed save keeps the field open with the typed number and says so", async () => {
    playersApi.editPlayer.mockRejectedValueOnce(new Error("down"));
    const n = await mount({ menuOn: asked });
    await n.press("message-whatsapp");
    await n.changeText("whatsapp-phone-number", "912 345 678");
    await n.press("whatsapp-phone-save");
    await n.flush();
    expect(toast.error).toHaveBeenCalledWith("messages.whatsapp.saveFailed");
    expect(n.queryByTestId("whatsapp-phone-dialog")).not.toBeNull();
    expect(n.byTestId("whatsapp-phone-number").props.value).toBe("912 345 678");
    expect(n.byTestId("whatsapp-phone-save").props.disabled).toBeFalsy();
    expect(linking.openURL).not.toHaveBeenCalled();
  });

  it("[MESSAGING-WHATSAPP-HANDOFF-13] with the keyboard up the field can put it away and Save stays outside the scrolled body", async () => {
    const dismiss = vi.fn();
    (Keyboard as unknown as { dismiss: () => void }).dismiss = dismiss;
    const n = await mount({ menuOn: asked });
    await n.press("message-whatsapp");
    expect(n.queryByTestId("whatsapp-phone-hide-keyboard")).toBeNull();
    await act(async () => __emitKeyboardEvent("keyboardWillShow", { endCoordinates: { screenY: 538, height: 336 } }));
    await n.press("whatsapp-phone-hide-keyboard");
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(n.queryByTestId("whatsapp-phone-dialog")).not.toBeNull();
    // The body scrolls; the buttons are pinned under it.
    type Node = { parent: Node | null };
    const inside = (node: Node, ancestor: unknown) => {
      for (let x = node.parent; x; x = x.parent) if (x === ancestor) return true;
      return false;
    };
    const body = n.byTestId("whatsapp-phone-body");
    expect(body.props.keyboardShouldPersistTaps).toBe("handled");
    expect(inside(n.byTestId("whatsapp-phone-number") as unknown as Node, body)).toBe(true);
    expect(inside(n.byTestId("whatsapp-phone-save") as unknown as Node, body)).toBe(false);
    await act(async () => __emitKeyboardEvent("keyboardWillHide", { endCoordinates: { screenY: 874, height: 0 } }));
    expect(n.queryByTestId("whatsapp-phone-hide-keyboard")).toBeNull();
  });
});


describe("the record of opening on iOS", () => {
  it("[MESSAGING-WHATSAPP-HANDOFF-11] opening WhatsApp records it and the coach's bubble says so", async () => {
    rosterRow.phone = "912 345 678";
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    client.setQueryData(queryKeys.conversation("7"), { id: "7", messages: [fresh, asked] });
    let n = await mount({ menuOn: asked, client });
    expect(n.queryByTestId("message-whatsapp-opened-1")).toBeNull();
    await n.press("message-whatsapp");
    await n.flush();
    expect(linking.openURL).toHaveBeenCalledTimes(1);
    expect(messagesApi.recordWhatsappOpened).toHaveBeenCalledWith("1");
    // The cached conversation the screen reads takes the time, on that message only.
    const cached = client.getQueryData<{ messages: Message[] }>(queryKeys.conversation("7"))!;
    expect(cached.messages.map((m) => m.whatsappOpenedAt)).toEqual([undefined, "2027-01-20T12:05:00Z"]);
    // The bubble draws the line from the field (after a reload too: the server serves it).
    act(() => n.root.unmount());
    n = await mount({ messages: cached.messages });
    expect(n.queryByTestId("message-whatsapp-opened-1")).not.toBeNull();
    expect(n.queryByTestId("message-whatsapp-opened-2")).toBeNull();
    // A student's payload carries no field: nothing.
    act(() => n.root.unmount());
    n = await mount({ isCoach: false });
    expect(n.queryByTestId("message-whatsapp-opened-1")).toBeNull();
    // An opening on another day than today shows its date with the time; today's, the time alone.
    const today = new Date(2027, 0, 20, 18, 0);
    expect(formatOpenedAt(new Date(2027, 0, 20, 9, 5).toISOString(), today)).toBe("09:05");
    expect(formatOpenedAt(new Date(2027, 0, 18, 9, 5).toISOString(), today)).toBe("18/01 09:05");
  });

  it("[MESSAGING-WHATSAPP-HANDOFF-20] a group conversation shows no action", async () => {
    rosterRow.phone = "912 345 678";
    // The first other participant is this coach's student, but the payload says the conversation is a group.
    let n = await mount({ menuOn: asked, isGroup: true });
    expect(n.queryByTestId("message-whatsapp-mark-1")).toBeNull();
    expect(n.queryByTestId("message-whatsapp")).toBeNull();
    // The same thread one-to-one carries it (the control).
    act(() => n.root.unmount());
    n = await mount({ menuOn: asked, isGroup: false });
    expect(n.queryByTestId("message-whatsapp-mark-1")).not.toBeNull();
  });

  it("[MESSAGING-WHATSAPP-HANDOFF-19] a failed open or a saved number alone records nothing", async () => {
    // The phone saved from the action: no opening, no record.
    let n = await mount({ menuOn: asked });
    await n.press("message-whatsapp");
    await n.changeText("whatsapp-phone-number", "912 345 678");
    await n.press("whatsapp-phone-save");
    await n.flush();
    await n.flush();
    expect(n.queryByTestId("whatsapp-phone-dialog")).toBeNull();
    expect(messagesApi.recordWhatsappOpened).not.toHaveBeenCalled();
    // Linking refuses: no record, and the coach is told.
    act(() => n.root.unmount());
    rosterRow.phone = "912 345 678";
    linking.openURL.mockRejectedValueOnce(new Error("no handler"));
    n = await mount({ menuOn: asked });
    await n.press("message-whatsapp");
    await n.flush();
    expect(messagesApi.recordWhatsappOpened).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith("messages.whatsapp.openFailed");
  });
});
