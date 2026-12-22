/**
 * messaging.whatsapp-handoff wave 1 (PAD-972): the shared decision, number and link functions. Times are
 * pinned in January, when Lisbon's wall clock is UTC, so an old-engine naive `startsAt` and an instant read
 * the same.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { COUNTRIES, countryName } from "./countries";
import {
  PHONE_COUNTRY_CODES,
  PHONE_COUNTRY_ISO,
  STORED_PHONE_MAX_LENGTH,
  WHATSAPP_DEFAULT_COUNTRY_CODE,
  WHATSAPP_UNANSWERED_ASK_HOURS,
  WHATSAPP_UNANSWERED_TEXT_HOURS,
  buildWhatsappLink,
  joinPhoneField,
  openThenRecord,
  splitStoredPhone,
  tidyPhoneField,
  toWhatsappNumber,
  whatsappHandoffLink,
  whatsappHandoffOffered,
  whatsappHandoffText,
  type HandoffConversation,
  type HandoffMessage,
} from "./whatsapp-handoff";

const COACH = 10;
const STUDENT = 20;
const NOW = new Date("2027-01-20T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

let nextId = 1;
function msg(over: Partial<HandoffMessage> = {}): HandoffMessage {
  return { id: nextId++, senderId: COACH, messageType: "text", timestamp: hoursAgo(1), metadata: null, ...over };
}
/** An attendance request (old writes: naive wall-clock start), sent `h` hours ago. */
const reminder = (h: number, meta: Record<string, unknown> = {}) =>
  msg({ messageType: "notification_reminder", timestamp: hoursAgo(h), isAutomatic: true,
    metadata: { lessonInstanceId: 7, responded: false, startsAt: "2027-01-20T18:00:00", ...meta } });
/** A new-engine invitation (UTC start), sent `h` hours ago. */
const engineInvite = (h: number, meta: Record<string, unknown> = {}) =>
  msg({ messageType: "notification_invite", timestamp: hoursAgo(h), isAutomatic: true,
    metadata: { engine: "new", invitationId: 3, lessonInstanceId: 7, state: "open", startsAt: "2027-01-20T18:00:00Z", ...meta } });
/** A waiting-list offer, sent `h` hours ago; `meta` may add the start of criterion 18. */
const offer = (h: number, meta: Record<string, unknown> = {}) =>
  msg({ messageType: "waiting_list_offer", timestamp: hoursAgo(h), isAutomatic: true,
    metadata: { engine: "new", invitationId: 3, lessonInstanceId: 7, ...meta } });

function convo(messages: HandoffMessage[], over: Partial<HandoffConversation> = {}): HandoffConversation {
  return { viewerIsCoach: true, participantId: STUDENT, student: { userId: String(STUDENT) }, messages, now: NOW, ...over };
}
const offered = (m: HandoffMessage, c: Partial<HandoffConversation> = {}, all: HandoffMessage[] = [m]) =>
  whatsappHandoffOffered(m, convo(all, c));
const unclaimed = { student: { userId: STUDENT, pendingRegistration: true } };

describe("messaging.whatsapp-handoff: who and which messages", () => {
  it("[MESSAGING-WHATSAPP-HANDOFF-1] offered only to the coach of that student", () => {
    const m = reminder(5);
    expect(offered(m)).toBe(true);
    // a student viewing, a group, someone not on the roster, a roster row for another user
    expect(offered(m, { viewerIsCoach: false })).toBe(false);
    expect(offered(m, { isGroup: true })).toBe(false);
    expect(offered(m, { student: null })).toBe(false);
    expect(offered(m, { student: { userId: 99 } })).toBe(false);
    expect(offered(m, { participantId: null })).toBe(false);
    // the same for every kind, an unclaimed student's included
    const text = msg({ timestamp: hoursAgo(30) });
    expect(offered(text, { ...unclaimed, viewerIsCoach: false })).toBe(false);
    expect(offered(text, { ...unclaimed, isGroup: true })).toBe(false);
  });

  it("[MESSAGING-WHATSAPP-HANDOFF-2] a question is offered after the wait and only while answerable", () => {
    const wait = WHATSAPP_UNANSWERED_ASK_HOURS;
    // after the wait, each kind that asks; not before it
    expect(offered(reminder(wait))).toBe(true);
    expect(offered(reminder(wait - 0.1))).toBe(false);
    expect(offered(engineInvite(wait))).toBe(true);
    expect(offered(engineInvite(wait - 0.1))).toBe(false);
    expect(offered(offer(wait, { startsAt: "2027-01-20T18:00:00Z" }))).toBe(true);
    // answered, retired or deleted
    expect(offered(reminder(5, { responded: true, response: "yes" }))).toBe(false);
    expect(offered(reminder(5, { superseded: true }))).toBe(false);
    expect(offered({ ...reminder(5), classDeleted: true })).toBe(false);
    expect(offered(offer(5, { startsAt: "2027-01-20T18:00:00Z", responded: true, response: "expired" }))).toBe(false);
    // the class has started (wall clock for the old writes, instant for the engine)
    expect(offered(reminder(5, { startsAt: "2027-01-20T12:00:00" }))).toBe(false);
    expect(offered(reminder(5, { startsAt: "2027-01-20T11:00:00" }))).toBe(false);
    expect(offered(engineInvite(5, { startsAt: "2027-01-20T12:00:00Z" }))).toBe(false);
    expect(offered(offer(5, { startsAt: "2027-01-20T11:59:00Z" }))).toBe(false);
    // an invitation no longer open: withdrawn, answered, reopened, closed, cancelled
    for (const state of ["withdrawn", "answered", "sorry", "reopened", "closed_same_hour", "class_cancelled"]) {
      expect(offered(engineInvite(5, { state }))).toBe(false);
    }
    // a message that does not say when its class starts: every offer written before criterion 18
    expect(offered(offer(5))).toBe(false);
    expect(offered(offer(5), unclaimed)).toBe(false);
    expect(offered(reminder(5, { startsAt: undefined }))).toBe(false);
    expect(offered(reminder(5, { startsAt: "not a date" }))).toBe(false);
  });

  it("[MESSAGING-WHATSAPP-HANDOFF-3] the coach's latest unanswered text is offered", () => {
    const wait = WHATSAPP_UNANSWERED_TEXT_HOURS;
    const older = msg({ timestamp: hoursAgo(wait + 5) });
    const latest = msg({ timestamp: hoursAgo(wait) });
    const all = [latest, older];
    expect(offered(latest, {}, all)).toBe(true);
    expect(offered(older, {}, all)).toBe(false); // only the latest
    // before the wait
    const fresh = msg({ timestamp: hoursAgo(wait - 0.1) });
    expect(offered(fresh, {}, [older, fresh])).toBe(false);
    expect(offered(older, {}, [older, fresh])).toBe(false);
    // a word from the student after it removes it; one before it does not
    const reply = msg({ senderId: STUDENT, timestamp: hoursAgo(wait - 1) });
    expect(offered(latest, {}, [...all, reply])).toBe(false);
    const earlier = msg({ senderId: STUDENT, timestamp: hoursAgo(wait + 1) });
    expect(offered(latest, {}, [...all, earlier])).toBe(true);
    // a deleted latest text hands the action back to the one before it
    const deleted = msg({ timestamp: hoursAgo(wait), isDeleted: true });
    expect(offered(older, {}, [older, deleted])).toBe(true);
    // an automatic text (metadata, or flagged by the server) is not the coach's text
    expect(offered(msg({ timestamp: hoursAgo(wait), metadata: { classRequest: { id: 1 } } }))).toBe(false);
    expect(offered(msg({ timestamp: hoursAgo(wait), isAutomatic: true }))).toBe(false);
  });

  it("[MESSAGING-WHATSAPP-HANDOFF-4] an unclaimed student's messages are offered at once", () => {
    const now0 = hoursAgo(0);
    // every kind addressed to them, from the moment it is sent; every text, not only the latest
    const texts = [msg({ timestamp: now0 }), msg({ timestamp: hoursAgo(0.5) })];
    for (const t of texts) expect(offered(t, unclaimed, texts)).toBe(true);
    expect(offered(reminder(0), unclaimed)).toBe(true);
    expect(offered(engineInvite(0), unclaimed)).toBe(true);
    expect(offered(offer(0, { startsAt: "2027-01-20T18:00:00Z" }), unclaimed)).toBe(true);
    for (const messageType of ["added_to_class", "engine_side_moved", "profile_reminder"]) {
      const info = msg({ messageType, timestamp: now0, isAutomatic: true, metadata: { lessonInstanceId: 7 } });
      expect(offered(info, unclaimed)).toBe(true);
      expect(offered(info)).toBe(false); // a claimed student: informational messages are left out
    }
    const share = msg({ messageType: "system", timestamp: now0, isAutomatic: true, metadata: { kind: "evaluation_share", recordId: 1 } });
    expect(offered(share, unclaimed)).toBe(true);
    expect(offered(share)).toBe(false);
    // a question that can no longer be answered still is not
    expect(offered(reminder(0, { responded: true }), unclaimed)).toBe(false);
    expect(offered(engineInvite(0, { state: "withdrawn" }), unclaimed)).toBe(false);
    expect(offered(reminder(0, { startsAt: "2027-01-20T11:00:00" }), unclaimed)).toBe(false);
  });

  it("[MESSAGING-WHATSAPP-HANDOFF-5] never on messages to the coach, deleted or the student's own", () => {
    const old = hoursAgo(100);
    const never = [
      msg({ messageType: "engine_alert", timestamp: old, isAutomatic: true, metadata: { engine: "new", lessonInstanceId: 7 } }),
      msg({ messageType: "replacement_approval", timestamp: old, isAutomatic: true, metadata: { engine: "new", requestId: 1, responded: false } }),
      { ...reminder(100), isDeleted: true },
      msg({ timestamp: old, isDeleted: true }),
      msg({ senderId: STUDENT, timestamp: old }),
      { ...reminder(100), senderId: STUDENT },
      msg({ messageType: "system", timestamp: old, isAutomatic: true, metadata: { kind: "other" } }),
    ];
    for (const m of never) {
      expect(offered(m, {}, never)).toBe(false);
      expect(offered(m, unclaimed, never)).toBe(false);
    }
  });
});

describe("messaging.whatsapp-handoff: the number", () => {
  it("[MESSAGING-WHATSAPP-HANDOFF-6] one normaliser, listed country codes, default for a 9-digit mobile, unusable otherwise", () => {
    // a listed code after + or 00 is kept; digits only come back
    expect(toWhatsappNumber("+351 912 345 678")).toBe("351912345678");
    expect(toWhatsappNumber("00351912345678")).toBe("351912345678");
    expect(toWhatsappNumber("+44 7700 900123")).toBe("447700900123");
    expect(toWhatsappNumber("0044 7700 900123")).toBe("447700900123");
    expect(toWhatsappNumber("+34 612 345 678")).toBe("34612345678");
    expect(toWhatsappNumber("+1 (202) 555-0143")).toBe("12025550143");
    expect(toWhatsappNumber("+244 923 456 789")).toBe("244923456789");
    // separators of every kind are dropped
    expect(toWhatsappNumber("+351-912.345.678")).toBe("351912345678");
    expect(toWhatsappNumber("(+351) 912 345 678")).toBe("351912345678");
    expect(toWhatsappNumber("  +351 912 345 678  ")).toBe("351912345678");
    // 9 digits starting with 9 get the default country code
    expect(toWhatsappNumber("912345678")).toBe(`${WHATSAPP_DEFAULT_COUNTRY_CODE}912345678`);
    expect(toWhatsappNumber("912 345 678")).toBe("351912345678");
    // a code that is not on the list is kept too: the list limits the coach's choice, not a stored number
    expect(toWhatsappNumber("+86 131 2345 6789")).toBe("8613123456789"); // China
    expect(toWhatsappNumber("+7 912 345 6789")).toBe("79123456789"); // Russia
    expect(toWhatsappNumber("00350 2001 2345")).toBe("35020012345"); // Gibraltar
    // anything else is unusable
    for (const raw of [
      "212345678", "91234567", "9123456789", "351912345678", "", "   ", null, undefined, "abc", "+", "00",
      "+351 912 345 678 x", "91234a678", "351+912345678", "++351912345678", "+351", "00351", "+1234567",
      "+0351912345678", "+00351912345678", "+3519123456789012",
    ]) {
      expect(toWhatsappNumber(raw)).toBeNull();
    }
    // every result is digits only, with no + and no leading 0
    for (const raw of ["+351 912 345 678", "00351912345678", "912345678", "+1 202 555 0143"]) {
      expect(toWhatsappNumber(raw)).toMatch(/^[1-9]\d{7,14}$/);
    }
  });

  it("[MESSAGING-WHATSAPP-HANDOFF-6] the constants are messaging/constants.md's, and each listed code names its country", () => {
    const file = readFileSync(fileURLToPath(new URL("../../../../specflow/impl/messaging/constants.md", import.meta.url)), "utf8");
    const value = (key: string) => JSON.parse(new RegExp(`^\\s+${key}:\\s*(.+)$`, "m").exec(file)![1]);
    expect(WHATSAPP_UNANSWERED_ASK_HOURS).toBe(value("WHATSAPP_UNANSWERED_ASK_HOURS"));
    expect(WHATSAPP_UNANSWERED_TEXT_HOURS).toBe(value("WHATSAPP_UNANSWERED_TEXT_HOURS"));
    expect(WHATSAPP_DEFAULT_COUNTRY_CODE).toBe(value("WHATSAPP_DEFAULT_COUNTRY_CODE"));
    expect([...PHONE_COUNTRY_CODES]).toEqual(value("PHONE_COUNTRY_CODES"));
    expect(PHONE_COUNTRY_CODES[0]).toBe(WHATSAPP_DEFAULT_COUNTRY_CODE);
    // prefix-free, so a number's code is never ambiguous
    for (const a of PHONE_COUNTRY_CODES) for (const b of PHONE_COUNTRY_CODES) if (a !== b) expect(b.startsWith(a)).toBe(false);
    // each code's country is in COUNTRIES, so the list can show its name in both languages
    expect(Object.keys(PHONE_COUNTRY_ISO).sort()).toEqual([...PHONE_COUNTRY_CODES].sort());
    for (const code of PHONE_COUNTRY_CODES) {
      const iso = PHONE_COUNTRY_ISO[code];
      expect(COUNTRIES.some((c) => c.code === iso)).toBe(true);
      expect(countryName(iso, "pt")).not.toBe(iso);
    }
    expect(countryName(PHONE_COUNTRY_ISO["351"], "pt")).toBe("Portugal");
    expect(countryName(PHONE_COUNTRY_ISO["238"], "en")).toBe("Cape Verde");
  });
});

describe("messaging.whatsapp-handoff: the phone field's value", () => {
  it("[MESSAGING-WHATSAPP-HANDOFF-13] the stored number splits into a chosen code and the box, and saves with the code", () => {
    // no code: the default is chosen, the number stays as written
    expect(splitStoredPhone(null)).toEqual({ code: "351", number: "" });
    expect(splitStoredPhone("  ")).toEqual({ code: "351", number: "" });
    expect(splitStoredPhone("912 345 678")).toEqual({ code: "351", number: "912 345 678" });
    // a listed code is chosen and the rest goes in the box
    expect(splitStoredPhone("+351 912 345 678")).toEqual({ code: "351", number: "912 345 678" });
    expect(splitStoredPhone("00351912345678")).toEqual({ code: "351", number: "912345678" });
    expect(splitStoredPhone("+34 612 345 678")).toEqual({ code: "34", number: "612 345 678" });
    expect(splitStoredPhone("+1 (202) 555-0143")).toEqual({ code: "1", number: "(202) 555-0143" });
    expect(splitStoredPhone("+3 51-912 345 678")).toEqual({ code: "351", number: "912 345 678" });
    expect(splitStoredPhone("+238 991 2345")).toEqual({ code: "238", number: "991 2345" });
    expect(splitStoredPhone("(+351) 912 345 678")).toEqual({ code: "351", number: "912 345 678" });
    // an unlisted code: no code chosen, the whole number in the box, kept as it was when saved unchanged
    const china = "+86 131 2345 6789";
    expect(splitStoredPhone(china)).toEqual({ code: null, number: china });
    expect(joinPhoneField(splitStoredPhone(china))).toBe(china);
    // saving puts the chosen code in front, and criterion 6 reads it with that code
    expect(joinPhoneField({ code: "34", number: " 612 345 678 " })).toBe("+34 612 345 678");
    expect(toWhatsappNumber(joinPhoneField({ code: "34", number: "612 345 678" }))).toBe("34612345678");
    expect(toWhatsappNumber(joinPhoneField({ code: "351", number: "912345678" }))).toBe("351912345678");
    expect(joinPhoneField({ code: "351", number: "" })).toBe("");
    // a listed number round-trips
    for (const stored of ["+351 912 345 678", "+44 7700 900123", "+244 923 456 789"]) {
      expect(joinPhoneField(splitStoredPhone(stored))).toBe(stored);
    }
  });
});

describe("messaging.whatsapp-handoff: the link", () => {
  const claimed = { userId: STUDENT, pendingRegistration: false, activationToken: null };
  const pending = { userId: STUDENT, pendingRegistration: true, activationToken: "tok-abc" };
  const ORIGIN = "https://levapp.app";
  const classLink = (id: number) => `${ORIGIN}/c/${id}`;

  it("[MESSAGING-WHATSAPP-HANDOFF-9] the link carries the message and the right link for the student's state and the message's kind", () => {
    const ask = reminder(5);
    const text = msg();
    // an unclaimed student: their activation link, whatever the message
    for (const m of [ask, text]) {
      expect(whatsappHandoffLink(m, pending, ORIGIN, classLink)).toEqual({ kind: "activation", url: "https://levapp.app/register/20?t=tok-abc" });
      expect(whatsappHandoffLink(m, pending, ORIGIN)).toEqual({ kind: "activation", url: "https://levapp.app/register/20?t=tok-abc" });
    }
    // a claimed student, a message about a class: the class link when there is one (wave 4) ...
    const cls = whatsappHandoffLink(ask, claimed, ORIGIN, classLink);
    expect(cls).toEqual({ kind: "class", url: "https://levapp.app/c/7" });
    expect(cls.url).not.toMatch(/\?|t=|tok|20|answer|yes|no/);
    expect(whatsappHandoffLink(engineInvite(5), claimed, ORIGIN, classLink).kind).toBe("class");
    // ... and the app's address until then
    expect(whatsappHandoffLink(ask, claimed, ORIGIN)).toEqual({ kind: "app", url: ORIGIN });
    // any other message: the app's address, with or without a class link
    expect(whatsappHandoffLink(text, claimed, ORIGIN, classLink)).toEqual({ kind: "app", url: ORIGIN });
    const info = msg({ messageType: "added_to_class", isAutomatic: true, metadata: { lessonInstanceId: 7 } });
    expect(whatsappHandoffLink(info, claimed, ORIGIN, classLink).kind).toBe("app");
    // unclaimed but no token served: never a broken activation link
    expect(whatsappHandoffLink(text, { ...pending, activationToken: null }, ORIGIN).kind).toBe("app");

    // the text: the bubble's text, a blank line, one introduced link line
    const body = "Olá! Vens à aula de amanhã às 18:00?";
    const link = whatsappHandoffLink(ask, pending, ORIGIN);
    const out = whatsappHandoffText(body, "Para responderes, cria a tua conta:", link.url);
    expect(out).toBe(`${body}\n\nPara responderes, cria a tua conta: https://levapp.app/register/20?t=tok-abc`);
    expect(out.match(/https?:\/\//g)).toHaveLength(1);
    expect(whatsappHandoffText(`${body}\n`, "", ORIGIN)).toBe(`${body}\n\n${ORIGIN}`);

    // wa.me: the number of criterion 6 and the text as one parameter
    const wa = buildWhatsappLink(toWhatsappNumber("912 345 678")!, out);
    expect(wa.startsWith("https://wa.me/351912345678?text=")).toBe(true);
    expect(new URL(wa).searchParams.get("text")).toBe(out);
    expect(wa.split("?")).toHaveLength(2);
    const tricky = "Olá, João!\n\nVem à aula & traz água #1 🎾";
    expect(new URL(buildWhatsappLink("351912345678", tricky)).searchParams.get("text")).toBe(tricky);
    expect(buildWhatsappLink("351912345678", tricky)).not.toContain("#");
    expect(buildWhatsappLink("351912345678", "")).toBe("https://wa.me/351912345678?text=");
  });
});

describe("messaging.whatsapp-handoff: the record of opening", () => {
  it("[MESSAGING-WHATSAPP-HANDOFF-19] nothing is recorded when the open call fails", async () => {
    // The open call throws (web window.open) or rejects (iOS Linking.openURL): no record.
    const record = vi.fn(async () => undefined);
    await expect(openThenRecord(() => { throw new Error("blocked"); }, record)).resolves.toBe(false);
    await expect(openThenRecord(() => Promise.reject(new Error("no handler")), record)).resolves.toBe(false);
    expect(record).not.toHaveBeenCalled();
    // It succeeded: recorded once, after the open call, never before.
    const order: string[] = [];
    await expect(openThenRecord(() => { order.push("open"); }, async () => { order.push("record"); })).resolves.toBe(true);
    await expect(openThenRecord(async () => { order.push("open"); }, async () => { order.push("record"); })).resolves.toBe(true);
    expect(order).toEqual(["open", "record", "open", "record"]);
    // A failed record does not undo the opening.
    await expect(openThenRecord(() => undefined, () => Promise.reject(new Error("offline")))).resolves.toBe(true);
  });
});

describe("messaging.whatsapp-handoff: the phone field saves through one function", () => {
  it("[MESSAGING-WHATSAPP-HANDOFF-21] the field's number is tidied and an unusable one is refused", () => {
    // A number typed with its own code is saved as typed: the chosen code is not put in front again.
    expect(tidyPhoneField({ code: "351", number: "+34 612 345 678" })).toEqual({ ok: true, phone: "+34 612 345 678" });
    expect(tidyPhoneField({ code: "351", number: "0034 612 345 678" })).toEqual({ ok: true, phone: "0034 612 345 678" });
    // One leading 0 goes when a code is chosen, except Italy's.
    expect(tidyPhoneField({ code: "44", number: "07911 123456" })).toEqual({ ok: true, phone: "+44 7911 123456" });
    expect(tidyPhoneField({ code: "39", number: "06 1234 5678" })).toEqual({ ok: true, phone: "+39 06 1234 5678" });
    expect(tidyPhoneField({ code: "351", number: "912 345 678" })).toEqual({ ok: true, phone: "+351 912 345 678" });
    // No code chosen: as typed, when usable.
    expect(tidyPhoneField({ code: null, number: "+86 131 2345 6789" })).toEqual({ ok: true, phone: "+86 131 2345 6789" });
    // Unusable: refused, never saved.
    for (const v of [{ code: "351" as const, number: "12" }, { code: null, number: "12345" }, { code: "44" as const, number: "+44 12" }]) {
      expect(tidyPhoneField(v)).toEqual({ ok: false });
    }
    // Empty clears.
    expect(tidyPhoneField({ code: "351", number: "   " })).toEqual({ ok: true, phone: "" });
    // Never longer than the stored phone allows: a long but usable number is saved compact.
    const long = tidyPhoneField({ code: null, number: "+351 - 912 - 345 - 678 - 99" });
    expect(long).toEqual({ ok: true, phone: "+35191234567899" });
    for (const v of [
      { code: "351" as const, number: "912 345 678" }, { code: null, number: "+1 (202) 555 0123 4567" },
      { code: "353" as const, number: "0 87 123 4567 890" },
    ]) {
      const out = tidyPhoneField(v);
      if (out.ok) expect(out.phone.length).toBeLessThanOrEqual(STORED_PHONE_MAX_LENGTH);
    }
  });
});

describe("messaging.whatsapp-handoff: the links' address", () => {
  it("[MESSAGING-WHATSAPP-HANDOFF-22] links start with the given web origin", () => {
    const pending = { userId: STUDENT, pendingRegistration: true, activationToken: "tok" };
    const claimed = { userId: STUDENT, pendingRegistration: false, activationToken: null };
    const staging = "https://staging.levapp.app/";
    expect(whatsappHandoffLink(msg(), pending, staging).url).toBe("https://staging.levapp.app/register/20?t=tok");
    expect(whatsappHandoffLink(msg(), claimed, staging).url).toBe("https://staging.levapp.app");
    expect(whatsappHandoffLink(msg(), claimed, "https://levapp.app").url).toBe("https://levapp.app");
    // The shared module holds no address of its own.
    const source = readFileSync(fileURLToPath(new URL("./whatsapp-handoff.ts", import.meta.url)), "utf8");
    expect(source).not.toMatch(/https?:\/\/(www\.)?levapp\.app/);
  });
});
