// PAD-973: here the copy IS the behaviour. The three switch descriptions must say what the switch
// does, in both languages; web and iOS read these same locale files.
import { describe, expect, it } from "vitest";
import enCalendar from "../../../../../src/locales/en/calendar.json";
import ptCalendar from "../../../../../src/locales/pt/calendar.json";
import enSettings from "../../../../../src/locales/en/settings.json";
import ptSettings from "../../../../../src/locales/pt/settings.json";

const LANGS = [
  { lng: "pt", cal: ptCalendar.calendar, set: ptSettings.settings, reminder: "Vais à aula?", noInvites: "convites automáticos", pointer: 'usa "Convites automáticos" abaixo' },
  { lng: "en", cal: enCalendar.calendar, set: enSettings.settings, reminder: "Are you coming?", noInvites: "no automatic invitations", pointer: 'use "Automatic invitations" below' },
] as const;

describe("PAD-973 switch descriptions", () => {
  it.each(LANGS)("[CLASSES-CREATE-28] the class switch says reminders, and off also means no invitations ($lng)", ({ cal, reminder, noInvites, pointer }) => {
    for (const text of [cal.addClass.autoNotificationsDescription, cal.detail.autoNotificationsDescription]) {
      expect(text).toContain(`"${reminder}"`);
      expect(text).toContain(noInvites);
    }
    expect(cal.detail.autoNotificationsDescription).toContain(pointer);
    expect(cal.addClass.autoNotificationsDescription).not.toContain(pointer);
    expect(cal.detail.autoNotificationsDescription).toContain(`"${cal.autoInvites.title}"`);
  });

  it.each(LANGS)("[NOTIFICATIONS-TOGGLE-CLASS-14] the invitations hint leaves the reminders alone ($lng)", ({ lng, cal }) => {
    const hint = cal.autoInvites.hint;
    expect(hint).toMatch(lng === "pt" ? /Não altera os lembretes/ : /does not change the reminders/);
    expect(hint).not.toMatch(/sempre enviados|always sent/i);
  });

  it.each(LANGS)("[NOTIFICATIONS-CONFIG-103] the coach switch says reminders and invitations on all classes ($lng)", ({ lng, set }) => {
    const text = set.engine.automaticNotificationsDescription;
    expect(text).toMatch(lng === "pt" ? /Lembretes e convites automáticos em todas as tuas aulas/ : /reminders and invitations for all your classes/);
    expect(text).toMatch(lng === "pt" ? /a app não envia nada por si/ : /sends nothing on its own/);
    expect(text).not.toMatch(/presença|attendance/i);
  });
});
