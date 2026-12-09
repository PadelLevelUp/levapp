/**
 * PAD-972 (messaging.whatsapp-handoff criteria 6 and 9): the two pure functions web and iOS
 * share to open WhatsApp addressed to a student. One copy, so the same student never gets two
 * different numbers.
 */

/** Country code put in front of a number written without one (messaging constants.md). */
export const WHATSAPP_DEFAULT_COUNTRY_CODE = "351";

// E.164: at most 15 digits in all; 8 is the shortest international number we accept.
const MIN_INTERNATIONAL_DIGITS = 8;
const MAX_INTERNATIONAL_DIGITS = 15;
const SEPARATORS = /[\s\-.()]/g;

/**
 * The international digits WhatsApp needs (no `+`, no leading `00`), or null when the stored
 * phone is unusable. A `+` or `00` prefix keeps the number's own country code; exactly 9 digits
 * starting with 9 get the default country code; anything else (including empty) is unusable.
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
    if (
      international.length < MIN_INTERNATIONAL_DIGITS ||
      international.length > MAX_INTERNATIONAL_DIGITS
    ) {
      return null;
    }
    return international;
  }

  if (/^9\d{8}$/.test(compact)) return `${WHATSAPP_DEFAULT_COUNTRY_CODE}${compact}`;
  return null;
}

/** `https://wa.me/<digits>?text=<text>`; the caller composes the text and passes the digits of
 * {@link toWhatsappNumber}. */
export function buildWhatsappLink(digits: string, text: string): string {
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}
