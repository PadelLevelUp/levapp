/**
 * Cleanup for the specs that switch e2e-coach to the new engine (PAD-959).
 *
 * The engine's own bubbles carry `metadata.engine === "new"`. The coach's replies (engine-store rule 22)
 * and the student's cancellation notice are plain messages without that tag. So a spec remembers the
 * newest message id of the coach's chats with its students before the test, and afterwards removes
 * every message newer than that, each with its sender's login. Leftover messages would change
 * unread badges and previews in the messaging specs that use the same students.
 */
import type { APIRequestContext } from "@playwright/test";
import { API_APP } from "./api";

type Conversation = { id: number; participantName: string };
type Message = { id: number };

const auth = (tok: string) => ({ Authorization: `Bearer ${tok}` });

async function chats(request: APIRequestContext, coachToken: string, names: string[]): Promise<Conversation[]> {
  const res = await request.get(`${API_APP}/conversations`, { headers: auth(coachToken) });
  const list = ((await res.json()).conversations ?? []) as Conversation[];
  return list.filter((c) => names.includes(c.participantName));
}

async function messagesOf(request: APIRequestContext, coachToken: string, id: number): Promise<Message[]> {
  const res = await request.get(`${API_APP}/conversation/${id}?limit=200`, { headers: auth(coachToken) });
  return ((await res.json()).messages ?? []) as Message[];
}

/** The newest message id in each of the coach's chats with `names` (a chat not there yet reads as 0). */
export async function newestMessageIds(
  request: APIRequestContext,
  coachToken: string,
  names: string[],
): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  for (const conv of await chats(request, coachToken, names)) {
    const ids = (await messagesOf(request, coachToken, conv.id)).map((m) => m.id);
    out.set(conv.id, ids.length ? Math.max(...ids) : 0);
  }
  return out;
}

/** Remove every message newer than `before` in the coach's chats with `names`, trying each login in
 * `tokens` (a message can be deleted only by its sender). */
export async function removeMessagesSince(
  request: APIRequestContext,
  coachToken: string,
  names: string[],
  before: Map<number, number>,
  tokens: string[],
): Promise<void> {
  for (const conv of await chats(request, coachToken, names)) {
    const floor = before.get(conv.id) ?? 0;
    for (const m of (await messagesOf(request, coachToken, conv.id)).filter((x) => x.id > floor)) {
      for (const tok of tokens) {
        const res = await request.delete(`${API_APP}/message/${m.id}`, { headers: auth(tok) }).catch(() => null);
        if (res?.ok()) break;
      }
    }
  }
}
