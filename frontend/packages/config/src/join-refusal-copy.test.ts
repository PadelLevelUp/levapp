import { describe, expect, it } from "vitest";

import { JOIN_REFUSAL_CODES, joinRefusalKey, joinRefusalOf } from "./join-refusal-copy";
import { localeT } from "./testkit/locale-t";

describe("PAD-920 join refusals (classes.join-requests NJ1–NJ2)", () => {
  it("[CLASSES-JOIN-REQUESTS-37] every refusal code has copy in both locales", () => {
    for (const code of JOIN_REFUSAL_CODES) {
      const key = joinRefusalKey(code);
      expect(key).toBe(`calendar.joinRequest.refusal.${code}`);
      for (const lng of ["pt", "en"] as const) expect(localeT(lng)(key)).not.toBe(key);
    }
    expect(localeT("pt")(joinRefusalKey("side_full"))).toBe("Já não há vaga do teu lado. Podes entrar na lista de espera.");
    expect(localeT("en")(joinRefusalKey("busy_same_hour"))).toBe("You're already in another class at the same time");
    expect(localeT("en")(joinRefusalKey("has_spots"))).toBe("This class still has spots: ask to join.");
    expect(localeT("pt")(joinRefusalKey("already_on_list"))).toBe("Já estás na lista de espera desta aula.");
    expect(localeT("pt")(joinRefusalKey("private_unconfirmed"))).toBe("Confirma que queres entrar nesta aula privada.");
    // A code this build does not know never shows its raw key.
    const unknown = joinRefusalKey("something_new");
    for (const lng of ["pt", "en"] as const) expect(localeT(lng)(unknown)).not.toContain("something_new");
  });

  it("[CLASSES-JOIN-REQUESTS-62] the same-day line points to the coach and never reads as eligibility", () => {
    // NJ6 (the owner, 10 Dec 2026): "tell the student the real reason", "speak to your coach".
    const key = joinRefusalKey("same_day_class");
    expect(key).toBe("calendar.joinRequest.refusal.same_day_class");
    expect(localeT("pt")(key)).toBe("Já tens uma aula com este treinador nesse dia. Fala com o teu treinador.");
    expect(localeT("en")(key)).toBe("You already have a class with this coach that day. Talk to your coach.");
    for (const lng of ["pt", "en"] as const) {
      expect(localeT(lng)(key)).not.toBe(localeT(lng)(joinRefusalKey("ineligible")));
    }
  });

  it("reads the refusal body of a 409 and nothing else", () => {
    const side = { response: { status: 409, data: { code: "side_full", requestedSide: "left", sides: ["right"] } } };
    expect(joinRefusalOf(side)).toEqual({ code: "side_full", requestedSide: "left", sides: ["right"] });
    expect(joinRefusalOf({ response: { status: 400, data: { code: "side_full" } } })).toBeNull();
    expect(joinRefusalOf(null)).toBeNull();
  });
});
