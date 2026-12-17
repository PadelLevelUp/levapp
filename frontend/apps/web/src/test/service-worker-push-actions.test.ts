/**
 * PAD-936 (notifications.push-actions rule 12): the web push's Yes/No buttons. Runs the real
 * public/sw.js with a fake service-worker global. The worker shows the server's `actions`, and a
 * click on one hands `{messageId, conversationId, action}` to the page (an open window by
 * `postMessage`, a window it opens when that page asks); it never posts an answer itself, never
 * navigates an open window and never puts the answer in an address.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const SW = readFileSync(resolve(__dirname, "../../public/sw.js"), "utf8");
const URL_OF = "/messages/40?message=900";
const ACTIONS = [{ action: "yes", title: "Sim" }, { action: "no", title: "Não" }];

function worker({ windows = 1, now = (): number => 1_000_000 }: { windows?: number; now?: () => number } = {}) {
  const handlers: Record<string, (e: unknown) => void> = {};
  const opened: { postMessage: ReturnType<typeof vi.fn> }[] = [];
  const open = Array.from({ length: windows }, () => {
    const client = {
      navigate: vi.fn(),
      postMessage: vi.fn(),
      focus: vi.fn(async () => client),
    };
    return client;
  });
  const clients = {
    matchAll: vi.fn(async () => open),
    openWindow: vi.fn(async () => null),
  };
  const fetch = vi.fn(() => Promise.reject(new Error("the worker must not fetch")));
  const showNotification = vi.fn();
  const self = {
    location: { origin: "https://levapp.app" },
    addEventListener: (type: string, fn: (e: unknown) => void) => (handlers[type] = fn),
    registration: { showNotification },
    skipWaiting: vi.fn(),
    clients,
    fetch,
  };
  const FakeDate = { now };
  runInNewContext(SW, { self, clients, URL, console, Promise, fetch, Date: FakeDate });

  const run = async (type: string, event: Record<string, unknown>) => {
    let done: Promise<unknown> = Promise.resolve();
    handlers[type]({ ...event, waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
  };
  return {
    open,
    opened,
    clients,
    fetch,
    showNotification,
    push: (payload: unknown) => run("push", { data: { json: () => payload } }),
    click: (action: string, data: Record<string, unknown>) =>
      run("notificationclick", { action, notification: { close: vi.fn(), data } }),
    ask: async () => {
      const source = { postMessage: vi.fn() };
      await run("message", { data: { type: "push-action-pending?" }, source });
      return source.postMessage;
    },
  };
}

const DATA = { url: URL_OF, messageId: 900, conversationId: 40 };

describe("web push buttons (sw.js)", () => {
  it("[NOTIFICATIONS-PUSH-ACTIONS-12] shows the server's buttons and keeps today's notification without them", async () => {
    const w = worker();
    await w.push({ title: "Nova mensagem", body: "Vens?", url: URL_OF, messageId: 900, conversationId: 40, actions: ACTIONS });
    expect(w.showNotification).toHaveBeenLastCalledWith("Nova mensagem", {
      body: "Vens?",
      icon: "/icons/192.png",
      data: DATA,
      actions: ACTIONS,
    });
    await w.push({ title: "Nova mensagem", body: "Olá", url: "/messages/40?message=901" });
    expect(w.showNotification).toHaveBeenLastCalledWith("Nova mensagem", {
      body: "Olá",
      icon: "/icons/192.png",
      data: { url: "/messages/40?message=901" },
    });
  });

  it("[NOTIFICATIONS-PUSH-ACTIONS-12] a button focuses or opens the app, which answers", async () => {
    // An open window: handed the action and focused, never navigated (a reload would lose it).
    const w = worker();
    await w.click("yes", DATA);
    expect(w.open[0].postMessage).toHaveBeenCalledWith({
      type: "push-action", messageId: 900, conversationId: 40, action: "yes",
    });
    expect(w.open[0].focus).toHaveBeenCalled();
    expect(w.open[0].navigate).not.toHaveBeenCalled();
    expect(w.clients.openWindow).not.toHaveBeenCalled();
    expect(w.fetch).not.toHaveBeenCalled();
    // Handed over already: a page that asks later gets nothing.
    expect(await w.ask()).not.toHaveBeenCalled();

    // No window: one is opened on the conversation, and the page asks for the action once loaded.
    const none = worker({ windows: 0 });
    await none.click("no", DATA);
    expect(none.clients.openWindow).toHaveBeenCalledWith(URL_OF);
    const reply = await none.ask();
    expect(reply).toHaveBeenCalledWith({ type: "push-action", messageId: 900, conversationId: 40, action: "no" });
    expect(none.fetch).not.toHaveBeenCalled();
  });

  it("[NOTIFICATIONS-PUSH-ACTIONS-12] a click on the body only opens the conversation", async () => {
    const w = worker();
    await w.click("", DATA);
    expect(w.open[0].navigate).toHaveBeenCalledWith(URL_OF);
    expect(w.open[0].postMessage).not.toHaveBeenCalled();
    expect(await w.ask()).not.toHaveBeenCalled();
  });

  it("[NOTIFICATIONS-PUSH-ACTIONS-5] a url never answers", async () => {
    const w = worker({ windows: 0 });
    await w.click("yes", DATA);
    const [opened] = w.clients.openWindow.mock.calls[0] as unknown as [string];
    expect(opened).toBe(URL_OF);
    expect(opened).not.toMatch(/yes|no\b|action/);
    // An action the worker does not know is a body click: no hand-over.
    const odd = worker({ windows: 0 });
    await odd.click("archive", DATA);
    expect(await odd.ask()).not.toHaveBeenCalled();
  });

  it("[NOTIFICATIONS-PUSH-ACTIONS-19] the pending action is handed out once and expires", async () => {
    let now = 1_000_000;
    const w = worker({ windows: 0, now: () => now });
    await w.click("yes", DATA);
    const first = await w.ask();
    expect(first).toHaveBeenCalledWith({ type: "push-action", messageId: 900, conversationId: 40, action: "yes" });
    expect(await w.ask()).not.toHaveBeenCalled();

    const late = worker({ windows: 0, now: () => now });
    await late.click("yes", DATA);
    now += 60_000;
    expect(await late.ask()).not.toHaveBeenCalled();
  });
});
