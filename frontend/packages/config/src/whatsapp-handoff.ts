/**
 * PAD-972, messaging.whatsapp-handoff wave 1 (criteria 1-6 and 9): the pure functions web and iOS share to
 * decide whether a message offers "send by WhatsApp", to turn the stored phone into the number WhatsApp
 * needs, and to build the wa.me link. One copy, so both apps decide alike and the same student never gets
 * two different numbers. No screen uses them yet (wave 2).
 */
import { lisbonNowMs, wallClockISOMs } from "./club-date";
import { engineInviteStartMs } from "./engine-invite-state";

// ── Constants (specflow/impl/messaging/constants.md; the test pins them to that file) ──────────────

/** Hours a message that asks something stays unanswered before it is offered (rule 3). */
export const WHATSAPP_UNANSWERED_ASK_HOURS = 3;
/** Hours the coach's own text stays without a word from the student before it is offered (rule 3). */
export const WHATSAPP_UNANSWERED_TEXT_HOURS = 24;
/** Country code put in front of a number written without one (rule 5). */
export const WHATSAPP_DEFAULT_COUNTRY_CODE = "351";
/** The country codes a number may carry, in the order the list shows them (rule 5). */
export const PHONE_COUNTRY_CODES = [
  "351", "34", "33", "44", "353", "49", "39", "31", "32", "41", "352", "55", "244", "258", "238", "1",
] as const;
export type PhoneCountryCode = (typeof PHONE_COUNTRY_CODES)[number];

/** Each listed code's country in `COUNTRIES`, so `countryName(PHONE_COUNTRY_ISO[code], lang)` names it. */
export const PHONE_COUNTRY_ISO: Record<PhoneCountryCode, string> = {
  "351": "PT", "34": "ES", "33": "FR", "44": "GB", "353": "IE", "49": "DE", "39": "IT", "31": "NL",
  "32": "BE", "41": "CH", "352": "LU", "55": "BR", "244": "AO", "258": "MZ", "238": "CV", "1": "US",
};

/** The stored phone's length (`users.phone`, String(20)): nothing the field saves is longer (criterion 21). */
export const STORED_PHONE_MAX_LENGTH = 20;

// ── The number (criterion 6) ──────────────────────────────────────────────────────────────────────

// E.164: at most 15 digits in all; 8 is the shortest international number we accept.
const MIN_INTERNATIONAL_DIGITS = 8;
const MAX_INTERNATIONAL_DIGITS = 15;
const SEPARATORS = /[\s\-.()]/g;

/** The listed country code an international number starts with, or null. The list is prefix-free. */
export function listedCountryCode(international: string): PhoneCountryCode | null {
  return PHONE_COUNTRY_CODES.find((code) => international.startsWith(code)) ?? null;
}

/**
 * The international digits WhatsApp needs (no `+`, no leading `00`), or null when the stored phone is
 * unusable. A `+` or `00` prefix keeps the number's own country code, listed or not (the list limits what
 * the coach can choose, not what a stored number may be); exactly 9 digits starting with 9 get the default
 * code; anything else (including empty) is unusable.
 */
export function toWhatsappNumber(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const compact = phone.replace(SEPARATORS, "");
  if (!compact) return null;

  let international: string | null = null;
  if (compact.startsWith("+")) international = compact.slice(1);
  else if (compact.startsWith("00")) international = compact.slice(2);

  if (international !== null) {
    if (!/^\d+$/.test(international)) return null;
    // a country code never starts with 0 (this also refuses "+00…")
    if (international.startsWith("0")) return null;
    if (international.length < MIN_INTERNATIONAL_DIGITS || international.length > MAX_INTERNATIONAL_DIGITS) {
      return null;
    }
    return international;
  }

  if (/^9\d{8}$/.test(compact)) return `${WHATSAPP_DEFAULT_COUNTRY_CODE}${compact}`;
  return null;
}

// ── The phone field reached from the action (criterion 13) ───────────────────────────────────────

/** What the phone field opens with: a chosen code (null: none) and what goes in the number box. */
export interface PhoneFieldValue {
  code: PhoneCountryCode | null;
  number: string;
}

const INTERNATIONAL_PREFIX = /^(\+|00)/;

/**
 * A stored phone split for the field: a listed code after `+`/`00` is chosen and the rest goes in the
 * box; a code that is not listed leaves no code chosen and the whole number in the box; a number with no
 * code (or none at all) gets the default code chosen and stays as written.
 */
export function splitStoredPhone(stored: string | null | undefined): PhoneFieldValue {
  const text = (stored ?? "").trim();
  const opened = text.replace(/^\(\s*/, ""); // "(+351) 912 …" is written with the code in brackets
  if (!INTERNATIONAL_PREFIX.test(opened)) return { code: WHATSAPP_DEFAULT_COUNTRY_CODE, number: text };
  const afterPrefix = opened.replace(INTERNATIONAL_PREFIX, "");
  const digits = afterPrefix.replace(SEPARATORS, "");
  const code = listedCountryCode(digits);
  if (!code) return { code: null, number: text };
  // Drop the code's digits (and any separators between them) from what was written, then leading separators.
  let rest = afterPrefix;
  for (let seen = 0; seen < code.length; ) {
    if (/\d/.test(rest[0])) seen++;
    rest = rest.slice(1);
  }
  // Separators left between the code and the number go; an opening bracket belongs to the number.
  return { code, number: rest.replace(/^[\s\-.)]+/, "") };
}

/**
 * What the field saves: the chosen code in front of the number (`+34 612 345 678`); with no code chosen,
 * the number as written, so an unchanged unlisted number is kept as it was. An empty box saves empty.
 */
export function joinPhoneField({ code, number }: PhoneFieldValue): string {
  const typed = number.trim();
  if (!typed) return "";
  return code ? `+${code} ${typed}` : typed;
}

/** What the phone field saves (rule 5, criterion 21), or `ok: false` when it must not save. */
export type TidiedPhone = { ok: true; phone: string } | { ok: false };

/**
 * The one function both apps' phone fields save through (the handoff dialog and the coach's edit of the student):
 * - empty clears the number (`""`);
 * - a number typed with its own code (`+` or `00`) is kept as typed; the chosen code is not added in front;
 * - with a code chosen, one `0` in front of the national number is dropped, except for Italy (`39`);
 * - what {@link toWhatsappNumber} reads as unusable is refused;
 * - longer than the stored phone allows, it is saved compact (`+<digits>`, at most 16 characters).
 */
export function tidyPhoneField({ code, number }: PhoneFieldValue): TidiedPhone {
  const typed = number.trim();
  if (!typed) return { ok: true, phone: "" };
  let phone: string;
  if (INTERNATIONAL_PREFIX.test(typed.replace(/^\(\s*/, ""))) phone = typed;
  else if (code) phone = `+${code} ${code === "39" ? typed : typed.replace(/^0(?!0)/, "")}`;
  else phone = typed;
  const digits = toWhatsappNumber(phone);
  if (!digits) return { ok: false };
  if (phone.length > STORED_PHONE_MAX_LENGTH) phone = `+${digits}`;
  return { ok: true, phone };
}

// ── Whether a message offers the action (criteria 1-5) ───────────────────────────────────────────

/** The part of a message the decision reads (`Message` in `@levelup/types` fits). */
export interface HandoffMessage {
  id: string | number;
  senderId: string | number;
  messageType?: string;
  isDeleted?: boolean;
  isAutomatic?: boolean;
  classDeleted?: boolean;
  /** When it was sent: an instant (the server sends it with `Z`). */
  timestamp: string;
  metadata?: Record<string, unknown> | null;
}

/** The coach's roster row for the other participant (`CoachPlayer` fits). */
export interface HandoffStudent {
  userId: string | number;
  pendingRegistration?: boolean;
}

export interface HandoffConversation {
  /** The viewer is a coach. */
  viewerIsCoach: boolean;
  /** A group conversation never offers the action. */
  isGroup?: boolean;
  /** The other participant's user id. */
  participantId: string | number | null;
  /** The viewer's roster row whose `userId` is the participant; null when they are not on the roster. */
  student: HandoffStudent | null;
  /** The conversation's messages, in any order. */
  messages: readonly HandoffMessage[];
  now: Date;
}

/** Messages that ask the student something (rule 2). */
const ASKS = new Set(["notification_reminder", "notification_invite", "waiting_list_offer"]);
/** Informational messages, offered only to an unclaimed student (rules 2 and 4). */
const INFORMATIONAL = new Set(["added_to_class", "engine_side_moved", "profile_reminder"]);

type Kind = "ask" | "text" | "info" | "never";

function kindOf(m: HandoffMessage): Kind {
  const type = m.messageType ?? "text";
  if (ASKS.has(type)) return "ask";
  if (INFORMATIONAL.has(type)) return "info";
  if (type === "system" && m.metadata?.kind === "evaluation_share") return "info";
  // A person's text: a `text` with no metadata (messaging.messages rule 6). Everything else, the messages
  // addressed to the coach (`engine_alert`, `replacement_approval`) included, never offers it.
  if (type === "text" && m.metadata == null && !m.isAutomatic) return "text";
  return "never";
}

const HOUR_MS = 3_600_000;
const sentMs = (m: HandoffMessage) => Date.parse(m.timestamp);
const same = (a: string | number | null | undefined, b: string | number | null | undefined) =>
  a != null && b != null && String(a) === String(b);

/**
 * Rule 3's "still answerable", from the message alone: not answered, not retired, its class not deleted
 * and not started; a new-engine invitation must also still be open. A message whose metadata does not say
 * when its class starts is never offered (the waiting-list offers written before criterion 18).
 */
export function handoffAskAnswerable(m: HandoffMessage, now: Date): boolean {
  if (m.classDeleted) return false;
  const meta = m.metadata ?? {};
  if (meta.responded === true || meta.superseded === true) return false;
  const startsAt = typeof meta.startsAt === "string" ? meta.startsAt : null;
  if (!startsAt) return false;
  if (meta.engine === "new") {
    // The engine's start is a UTC instant (engine-invite-state NB1); an invitation must still be open.
    if (m.messageType === "notification_invite" && meta.state !== "open") return false;
    const start = engineInviteStartMs({ startsAt });
    return start !== null && now.getTime() < start;
  }
  // The older writes keep the club's wall clock with no zone (notification_service PAD-577).
  const start = wallClockISOMs(startsAt);
  return !Number.isNaN(start) && lisbonNowMs(now) < start;
}

/** Whether `message` offers "send by WhatsApp" in `conversation` (rules 1-5). */
export function whatsappHandoffOffered(message: HandoffMessage, conversation: HandoffConversation): boolean {
  const { student, now } = conversation;
  // Rule 1: a coach, one to one, with a student on their roster.
  if (!conversation.viewerIsCoach || conversation.isGroup || !student) return false;
  if (!same(student.userId, conversation.participantId)) return false;
  // Rule 5: never a deleted message or one the student wrote.
  if (message.isDeleted || same(message.senderId, student.userId)) return false;

  const kind = kindOf(message);
  if (kind === "never") return false;
  const sent = sentMs(message);
  if (Number.isNaN(sent)) return false;

  // Rule 4: an unclaimed student sees nothing in the app, so everything to them is offered at once.
  if (student.pendingRegistration) return kind !== "ask" || handoffAskAnswerable(message, now);

  if (kind === "ask") {
    return now.getTime() - sent >= WHATSAPP_UNANSWERED_ASK_HOURS * HOUR_MS && handoffAskAnswerable(message, now);
  }
  if (kind === "text") {
    // Only the coach's latest text, while the student has written nothing since.
    const latest = conversation.messages
      .filter((m) => !m.isDeleted && !same(m.senderId, student.userId) && kindOf(m) === "text")
      .reduce<HandoffMessage | null>((best, m) => (best === null || sentMs(m) > sentMs(best) ? m : best), null);
    if (!latest || !same(latest.id, message.id)) return false;
    const studentSince = conversation.messages.some((m) => same(m.senderId, student.userId) && sentMs(m) > sent);
    return !studentSince && now.getTime() - sent >= WHATSAPP_UNANSWERED_TEXT_HOURS * HOUR_MS;
  }
  return false; // informational, to a claimed student
}

// ── The link and its text (criterion 9) ──────────────────────────────────────────────────────────

/** The student the link is for: their roster row (`CoachPlayer` fits). */
export interface HandoffLinkStudent {
  userId: string | number;
  pendingRegistration?: boolean;
  /** auth.activate rule 3: present while the account is unclaimed. */
  activationToken?: string | null;
}

export type HandoffLinkKind = "activation" | "class" | "app";

/**
 * The one link the text ends with (rule 10): an unclaimed student's activation link; otherwise the class
 * link for a message that asks about a class, and the app's address for anything else. `classLink` turns
 * an occurrence id into its link; until the class link exists (wave 4) callers pass none and a class
 * message gets the app's address. `webOrigin` is the server's public web origin (`GET /public-web-origin`).
 */
export function whatsappHandoffLink(
  message: HandoffMessage,
  student: HandoffLinkStudent,
  webOrigin: string,
  classLink?: (lessonInstanceId: number) => string,
): { kind: HandoffLinkKind; url: string } {
  // Criterion 22: every link starts with the public web origin the server names; the client holds none.
  const origin = webOrigin.trim().replace(/\/+$/, "");
  if (student.pendingRegistration && student.activationToken) {
    const id = encodeURIComponent(String(student.userId));
    return { kind: "activation", url: `${origin}/register/${id}?t=${encodeURIComponent(student.activationToken)}` };
  }
  const occurrence = message.metadata?.lessonInstanceId;
  if (classLink && kindOf(message) === "ask" && typeof occurrence === "number") {
    return { kind: "class", url: classLink(occurrence) };
  }
  return { kind: "app", url: origin };
}

/** The text WhatsApp opens with: the bubble's text, a blank line, then the introduced link (rule 7). */
export function whatsappHandoffText(bubbleText: string, intro: string, url: string): string {
  const line = intro.trim() ? `${intro.trim()} ${url}` : url;
  return `${bubbleText.trimEnd()}\n\n${line}`;
}

/** `https://wa.me/<digits>?text=<text>`; the digits come from {@link toWhatsappNumber}. */
export function buildWhatsappLink(digits: string, text: string): string {
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

/**
 * Rule 9 / criterion 19: open WhatsApp, then record the opening — only once the open call succeeded. `open`
 * throwing or rejecting records nothing and resolves `false`. Saving the phone number alone never comes here.
 * A failed record is swallowed: WhatsApp is already open, and the bubble simply shows no line yet.
 */
export async function openThenRecord(
  open: () => unknown,
  record: () => Promise<unknown>,
): Promise<boolean> {
  try {
    await open();
  } catch {
    return false;
  }
  try {
    await record();
  } catch {
    // The opening stands; only its record is missing.
  }
  return true;
}
