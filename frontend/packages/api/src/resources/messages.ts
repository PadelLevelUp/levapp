import type { BlockedUser, Conversation, Message } from "@levelup/types";
import { getApi } from "../client";

/** `unread` (messaging.conversations rule 17, PAD-648): only the conversations with unread messages. */
export async function getConversations(page = 1, limit = 20, unread = false): Promise<{ conversations: Conversation[]; hasMore: boolean }> {
  const res = await getApi().get("/app/conversations", {
    params: unread ? { page, limit, unread: 1 } : { page, limit },
  });
  return res.data;
}

/**
 * One conversation with a page of its thread.
 *
 * PAD-208 / messaging.conversation-detail rule 1: `limit` bounds the page to the
 * NEWEST messages, `before` (a message id, exclusive — the previous page's
 * `oldestMessageId`) walks backwards from there. Omitting `limit` asks for the
 * whole history, which is the deprecated branch kept for builds already in the
 * field; new callers always pass one.
 */
export async function getConversation(
  conversationId: string,
  params?: { limit?: number; before?: string | number | null }
): Promise<Conversation> {
  const query: Record<string, string | number> = {};
  if (params?.limit != null) query.limit = params.limit;
  if (params?.before != null) query.before = params.before;

  const res = await getApi().get(`/app/conversation/${conversationId}`, {
    params: query,
  });
  return res.data;
}

export async function getUnreadMessagesCount() {
  const res = await getApi().get(`/app/messages/unread_count`);
  return res.data;
}

export async function sendMessage(payload: {
  conversationId: string;
  content: string;
  replyToId?: string;
}): Promise<Message> {
  const res = await getApi().post("/app/message", {
    conversationId: payload.conversationId,
    text: payload.content,
    replyToId: payload.replyToId ?? null,
  });
  return res.data;
}

export async function editMessage(
  messageId: string,
  content: string
): Promise<void> {
  await getApi().put(`/app/message/${messageId}`, { text: content });
}

export async function deleteMessage(messageId: string): Promise<void> {
  await getApi().delete(`/app/message/${messageId}`);
}

export async function toggleReaction(
  messageId: string,
  emoji: string
): Promise<void> {
  await getApi().post(`/app/message/${messageId}/reaction`, { emoji });
}

/**
 * Either a participant id list (coach → roster/club player, student → coach)
 * or — messaging.direct-by-username — an exact username a student types.
 * The two keys are exclusive; the server answers 400 when both are sent.
 */
export type CreateConversationPayload =
  | { otherParticipants: [string]; otherUsername?: never }
  | { otherUsername: string; otherParticipants?: never };

export async function createConversation(
  payload: CreateConversationPayload
): Promise<Conversation> {
  const body =
    "otherUsername" in payload && payload.otherUsername !== undefined
      ? { otherUsername: payload.otherUsername }
      : { otherParticipants: payload.otherParticipants };
  const res = await getApi().post("/app/conversation", body);
  return res.data;
}

export async function markConversationRead(conversationId: string) {
  await getApi().post(`/app/conversation/${conversationId}/read`);
}

export async function blockUser(userId: string): Promise<void> {
  await getApi().post(`/app/users/${userId}/block`);
}

export async function unblockUser(userId: string): Promise<void> {
  await getApi().delete(`/app/users/${userId}/block`);
}

export async function getBlockedUsers(): Promise<BlockedUser[]> {
  const res = await getApi().get("/app/blocked-users");
  return res.data;
}

export async function reportMessage(
  messageId: string,
  reason?: string
): Promise<void> {
  await getApi().post(`/app/messages/${messageId}/report`, { reason });
}

/** messaging.whatsapp-handoff rule 9 (PAD-972): the coach opened WhatsApp from this message. */
export async function recordWhatsappOpened(
  messageId: string | number
): Promise<{ messageId: number; whatsappOpenedAt: string }> {
  const res = await getApi().post(`/app/messages/${messageId}/whatsapp-opened`);
  return res.data;
}
