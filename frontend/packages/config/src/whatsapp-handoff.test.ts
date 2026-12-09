import { describe, expect, it } from "vitest";
import {
  WHATSAPP_DEFAULT_COUNTRY_CODE,
  buildWhatsappLink,
  toWhatsappNumber,
} from "./whatsapp-handoff";

describe("whatsapp-handoff", () => {
  it("[MESSAGING-WHATSAPP-HANDOFF-6] the default country code matches messaging/constants.md", () => {
    expect(WHATSAPP_DEFAULT_COUNTRY_CODE).toBe("351");
  });

  it("[MESSAGING-WHATSAPP-HANDOFF-6] one normaliser, default country for a 9-digit mobile, unusable otherwise", () => {
    // a number with + or 00 keeps its own country code; digits only come back
    expect(toWhatsappNumber("+351 912 345 678")).toBe("351912345678");
    expect(toWhatsappNumber("00351912345678")).toBe("351912345678");
    expect(toWhatsappNumber("+44 7700 900123")).toBe("447700900123");
    expect(toWhatsappNumber("0044 7700 900123")).toBe("447700900123");
    // separators of every kind are dropped
    expect(toWhatsappNumber("+351-912.345.678")).toBe("351912345678");
    expect(toWhatsappNumber("(+351) 912 345 678")).toBe("351912345678");
    expect(toWhatsappNumber("  +351 912 345 678  ")).toBe("351912345678");
    // 9 digits starting with 9 get the default country code
    expect(toWhatsappNumber("912345678")).toBe("351912345678");
    expect(toWhatsappNumber("912 345 678")).toBe("351912345678");
    expect(toWhatsappNumber("912-345-678")).toBe("351912345678");
    // anything else is unusable
    expect(toWhatsappNumber("212345678")).toBeNull(); // 9 digits, not a mobile
    expect(toWhatsappNumber("91234567")).toBeNull(); // 8 digits
    expect(toWhatsappNumber("9123456789")).toBeNull(); // 10 digits, no prefix
    expect(toWhatsappNumber("351912345678")).toBeNull(); // code without + or 00
    expect(toWhatsappNumber("")).toBeNull();
    expect(toWhatsappNumber("   ")).toBeNull();
    expect(toWhatsappNumber(null)).toBeNull();
    expect(toWhatsappNumber(undefined)).toBeNull();
    expect(toWhatsappNumber("abc")).toBeNull();
    expect(toWhatsappNumber("+")).toBeNull();
    expect(toWhatsappNumber("00")).toBeNull();
    expect(toWhatsappNumber("+351 912 345 678 x")).toBeNull(); // letters mixed in
    expect(toWhatsappNumber("91234a678")).toBeNull();
    expect(toWhatsappNumber("351+912345678")).toBeNull(); // + in the middle
    expect(toWhatsappNumber("++351912345678")).toBeNull();
    expect(toWhatsappNumber("+351")).toBeNull(); // too short after +
    expect(toWhatsappNumber("00351")).toBeNull(); // too short after 00
    expect(toWhatsappNumber("+1234567")).toBeNull(); // 7 digits
    expect(toWhatsappNumber("+0351912345678")).toBeNull(); // a country code never starts with 0
    expect(toWhatsappNumber("+00351912345678")).toBeNull();
    expect(toWhatsappNumber("+1234567890123456")).toBeNull(); // 16 digits, over the E.164 maximum
  });

  it("[MESSAGING-WHATSAPP-HANDOFF-6] the result is digits only, with no + and no leading 00", () => {
    for (const raw of ["+351 912 345 678", "00351912345678", "912345678"]) {
      expect(toWhatsappNumber(raw)).toMatch(/^[1-9]\d{7,14}$/);
    }
  });

  it("[MESSAGING-WHATSAPP-HANDOFF-9] the link carries the message and the right link for the student's state", () => {
    expect(buildWhatsappLink("351912345678", "Hello")).toBe(
      "https://wa.me/351912345678?text=Hello",
    );
    // newlines, accents, emoji, & and # all survive as one text parameter
    const text = "Olá, João!\n\nVem à aula & traz água #1 🎾\nhttps://example.test/a?b=c";
    const link = buildWhatsappLink("351912345678", text);
    expect(link).toBe(`https://wa.me/351912345678?text=${encodeURIComponent(text)}`);
    expect(link).toContain("%0A%0A");
    expect(link).toContain("%26");
    expect(link).toContain("%23");
    expect(link).toContain("%C3%A1");
    expect(link).toContain("%F0%9F%8E%BE");
    expect(link.split("?")).toHaveLength(2);
    expect(link.split("&")).toHaveLength(1);
    expect(link).not.toContain("#");
    expect(new URL(link).searchParams.get("text")).toBe(text);
  });

  it("[MESSAGING-WHATSAPP-HANDOFF-9] an empty text still gives a well-formed link", () => {
    expect(buildWhatsappLink("351912345678", "")).toBe("https://wa.me/351912345678?text=");
  });
});
