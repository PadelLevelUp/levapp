/**
 * notifications.push-actions rule 12 (PAD-936): a web push's Yes or No, handed to the page by the
 * service worker. The page keeps it for the message's own bubble, which answers through its own call
 * with its own session. Each message is answered from a push at most once per browser tab session
 * (a reload, a second hand-over or a second ask posts nothing).
 */
export type PushAnswer = "yes" | "no";

export interface PushActionMessage {
  type: "push-action";
  messageId: number;
  conversationId: number;
  action: PushAnswer;
}

const HANDLED_KEY = "levapp.pushActionsHandled";
const pending = new Map<string, PushAnswer>();
const listeners = new Set<() => void>();
let askedThisLoad = false;

export function parsePushAction(data: unknown): PushActionMessage | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.type !== "push-action" || (d.action !== "yes" && d.action !== "no")) return null;
  const messageId = Number(d.messageId);
  const conversationId = Number(d.conversationId);
  if (!Number.isInteger(messageId) || !Number.isInteger(conversationId)) return null;
  return { type: "push-action", messageId, conversationId, action: d.action };
}

function handled(): string[] {
  try {
    const raw = sessionStorage.getItem(HANDLED_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.map(String) : [];
  } catch {
    return [];
  }
}

function markHandled(messageId: string): void {
  try {
    sessionStorage.setItem(HANDLED_KEY, JSON.stringify([...handled(), messageId].slice(-50)));
  } catch {
    // No storage: the in-memory map still answers once per load.
  }
}

/** Keep a hand-over for its bubble. False when this message was already answered from a push. */
export function acceptPushAction(msg: PushActionMessage): boolean {
  const key = String(msg.messageId);
  if (pending.has(key) || handled().includes(key)) return false;
  markHandled(key);
  pending.set(key, msg.action);
  listeners.forEach((fn) => fn());
  return true;
}

/** The pending answer for this message, once; null afterwards. */
export function claimPushAction(messageId: string | number): PushAnswer | null {
  const key = String(messageId);
  const action = pending.get(key) ?? null;
  pending.delete(key);
  return action;
}

export function subscribePushActions(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** True the first time in a page load: the page asks the worker for a pending action once. */
export function claimTheAsk(): boolean {
  if (askedThisLoad) return false;
  askedThisLoad = true;
  return true;
}

export function resetPushActionsForTests({ keepHandled = false }: { keepHandled?: boolean } = {}): void {
  pending.clear();
  listeners.clear();
  askedThisLoad = false;
  if (!keepHandled) {
    try {
      sessionStorage.removeItem(HANDLED_KEY);
    } catch {
      // ignore
    }
  }
}
