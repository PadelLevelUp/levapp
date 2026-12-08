/**
 * settings.explicit-save (PAD-506): the section is controlled (value/onChange). The engine
 * card holds the templates and sends them with the tab's one Save; its tests own that.
 */
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { MessageTemplates } from "@/types";

const updateNotificationConfig = vi.fn();
vi.mock("@/api/notificationEngine", () => ({
  updateNotificationConfig: (...a: unknown[]) => updateNotificationConfig(...a),
}));

const previewTemplate = vi.fn();
vi.mock("@/api/templatePreview", () => ({
  previewTemplate: (...a: unknown[]) => previewTemplate(...a),
}));

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: { success: (...a: unknown[]) => toastSuccess(...a), error: (...a: unknown[]) => toastError(...a) },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { MessageTemplatesSection } from "./MessageTemplatesSection";
import { waitFor } from "@testing-library/react";
import { SettingsUnsavedTestHarness } from "@/test/settingsUnsavedTestHarness";

const TEMPLATES: MessageTemplates = {
  invite: "invite {name}",
  confirm: "confirm {name}",
  decline: "decline {name}",
  spot_filled: "spot filled",
  reminder: "reminder {name}",
  reminder_followup: "reminder followup",
  reminder_confirmed: "reminder confirmed",
  reminder_declined: "reminder declined",
  waiting_list_offer: "waiting list offer",
  waiting_list_invite: "waiting list invite {side}",
};

// Mirrors how NotificationsEngineSection wires it: `onChange` feeds back into `templates`.
function Wrapper() {
  const [templates, setTemplates] = useState<MessageTemplates>(TEMPLATES);
  return <MessageTemplatesSection templates={templates} onChange={setTemplates} />;
}

beforeEach(() => {
  updateNotificationConfig.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
});

const unsavedIds = () => screen.getByTestId("unsaved-ids").textContent;
const reminderTextarea = () =>
  within(screen.getByTestId("template-row-reminder")).getByRole("textbox") as HTMLTextAreaElement;

describe("MessageTemplatesSection — controlled (settings.explicit-save, PAD-506)", () => {
  it("shows the templates it is given", () => {
    render(
      <SettingsUnsavedTestHarness>
        <Wrapper />
      </SettingsUnsavedTestHarness>
    );
    expect(reminderTextarea().value).toBe("reminder {name}");
  });

  it("an edit is handed to onChange with the other templates intact, and sends nothing itself", () => {
    const onChange = vi.fn();
    render(
      <SettingsUnsavedTestHarness>
        <MessageTemplatesSection templates={TEMPLATES} onChange={onChange} />
      </SettingsUnsavedTestHarness>
    );
    fireEvent.change(reminderTextarea(), { target: { value: "reminder {name} at {time}" } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({ ...TEMPLATES, reminder: "reminder {name} at {time}" });
    expect(updateNotificationConfig).not.toHaveBeenCalled();
  });

  it("the held value shows in the textarea; the section does not hold state of its own", () => {
    const onChange = vi.fn();
    render(
      <SettingsUnsavedTestHarness>
        <MessageTemplatesSection templates={TEMPLATES} onChange={onChange} />
      </SettingsUnsavedTestHarness>
    );
    fireEvent.change(reminderTextarea(), { target: { value: "typed" } });
    // controlled: the parent did not take the change, so the prop value still shows
    expect(reminderTextarea().value).toBe("reminder {name}");
  });

  it("has no Save button and reports nothing unsaved by itself (the engine card owns both)", () => {
    render(
      <SettingsUnsavedTestHarness>
        <Wrapper />
      </SettingsUnsavedTestHarness>
    );
    fireEvent.change(reminderTextarea(), { target: { value: "edited" } });
    expect(screen.queryByText("settings.templates.saveTemplates")).toBeNull();
    expect(unsavedIds()).toBe("");
    expect(updateNotificationConfig).not.toHaveBeenCalled();
  });
});

describe("MessageTemplatesSection — the waiting-list invitation (PAD-446, message-templates rules 2, 16)", () => {
  it("edits waiting_list_invite, offers {side} on it alone, and no longer lists waiting_list_placed", () => {
    render(
      <SettingsUnsavedTestHarness>
        <Wrapper />
      </SettingsUnsavedTestHarness>
    );
    expect(screen.queryByTestId("template-row-waiting_list_placed")).toBeNull();
    const row = screen.getByTestId("template-row-waiting_list_invite");
    expect(within(row).getByText("{side}")).toBeTruthy();
    expect(within(screen.getByTestId("template-row-invite")).queryByText("{side}")).toBeNull();
  });
});

describe("MessageTemplatesSection — placeholder hints (PAD-430, message-templates rule 3)", () => {
  const CLASS_KEYS = ["invite", "reminder", "reminder_followup", "waiting_list_invite"] as const;
  const EXPECTED = ["{name}", "{level}", "{weekday}", "{time}", "{type}", "{date}", "{court}"];

  it.each(CLASS_KEYS)("[NOTIFICATIONS-MESSAGE-TEMPLATES-10] offers all seven placeholders on %s", (key) => {
    render(
      <SettingsUnsavedTestHarness>
        <Wrapper />
      </SettingsUnsavedTestHarness>
    );
    const row = screen.getByTestId(`template-row-${key}`);
    for (const token of EXPECTED) {
      expect(within(row).getByText(token)).toBeTruthy();
    }
  });

  // PAD-489 (notifications.reminders rule 22): the two "added to class" messages are editable
  // like the others, and take {class} and {when} on top of the class vocabulary. A config
  // from before the keys existed has no text for them: the row still shows, empty, and the
  // server falls back to its default.
  it.each(["added_to_class", "added_to_class_coming"] as const)("offers the class vocabulary plus {class} and {when} on %s", (key) => {
    render(
      <SettingsUnsavedTestHarness>
        <Wrapper />
      </SettingsUnsavedTestHarness>
    );
    const row = screen.getByTestId(`template-row-${key}`);
    for (const token of [...EXPECTED, "{class}", "{when}"]) {
      expect(within(row).getByText(token)).toBeTruthy();
    }
  });

  it("inserts {court} into the textarea when its hint is clicked", () => {
    render(
      <SettingsUnsavedTestHarness>
        <Wrapper />
      </SettingsUnsavedTestHarness>
    );
    fireEvent.click(within(screen.getByTestId("template-row-reminder")).getByText("{court}"));
    expect(reminderTextarea().value).toContain("{court}");
  });
});


describe("MessageTemplatesSection explains templates and previews them (PAD-549)", () => {
  beforeEach(() => {
    previewTemplate.mockReset().mockImplementation(async (template: string) => ({
      text: template.replace("{day}", "amanhã").replace("{name}", "Ana"),
      examples: { name: "Ana", day: "amanhã", date: "09/10" },
    }));
  });

  it("[NOTIFICATIONS-MESSAGE-TEMPLATES-4] lists every field with its meaning and the server's example", async () => {
    render(<Wrapper />);
    expect(screen.getByTestId("template-help-field-day").textContent).toContain("settings.templates.help.fields.day");
    await waitFor(() => expect(screen.getByTestId("template-help-example-day").textContent).toBe("amanhã"));
    expect(screen.getByTestId("template-help-example-court").textContent).toBe("—");
  });

  it("offers {day} on the class templates", () => {
    render(<Wrapper />);
    expect(within(screen.getByTestId("template-row-invite")).getByText("{day}")).toBeTruthy();
  });

  it("[NOTIFICATIONS-MESSAGE-TEMPLATES-4] previews a class template through the server's formatter", async () => {
    render(<Wrapper />);
    const row = screen.getByTestId("template-row-invite");
    fireEvent.change(within(row).getByRole("textbox"), { target: { value: "vaga para {day}, {name}" } });
    await waitFor(() =>
      expect(screen.getByTestId("template-preview-invite").textContent).toContain("vaga para amanhã, Ana"),
      { timeout: 2000 }
    );
    expect(previewTemplate).toHaveBeenCalledWith("vaga para {day}, {name}", "invite");
  });
});

describe("MessageTemplatesSection — every placeholder in every field (PAD-670, message-templates rule 3a)", () => {
  const ALL_KEYS = Object.keys(TEMPLATES) as (keyof MessageTemplates)[];
  const VOCABULARY = [
    "{name}", "{level}", "{weekday}", "{time}", "{day}", "{type}", "{date}", "{court}", "{duration}", "{club}", "{class}", "{when}",
  ];

  beforeEach(() => {
    previewTemplate.mockReset().mockImplementation(async (template: string) => ({
      text: template.replace("{day}", "amanhã"),
      examples: { day: "amanhã" },
    }));
  });

  it.each(ALL_KEYS)("[NOTIFICATIONS-MESSAGE-TEMPLATES-2] offers the whole vocabulary and a preview on %s", async (key) => {
    render(<Wrapper />);
    const badges = screen.getByTestId(`template-variables-${key}`);
    for (const token of VOCABULARY) expect(within(badges).getByText(token)).toBeTruthy();
    expect(await screen.findByTestId(`template-preview-${key}`)).toBeTruthy();
    // {side} stays on the waiting-list invitation alone
    expect(within(badges).queryByText("{side}") !== null).toBe(key === "waiting_list_invite");
  });

  it("[NOTIFICATIONS-MESSAGE-TEMPLATES-2] inserting {day} into reminder_declined shows the server's preview, amanhã", async () => {
    render(<Wrapper />);
    fireEvent.click(within(screen.getByTestId("template-variables-reminder_declined")).getByText("{day}"));
    const area = within(screen.getByTestId("template-row-reminder_declined")).getByRole("textbox") as HTMLTextAreaElement;
    expect(area.value).toContain("{day}");
    await waitFor(
      () => expect(screen.getByTestId("template-preview-reminder_declined").textContent).toContain("amanhã"),
      { timeout: 2000 }
    );
  });
});

describe("PAD-836 {duration} and {club} (notifications.message-templates rule 23)", () => {
  beforeEach(() => {
    previewTemplate.mockReset().mockImplementation(async (template: string) => ({
      text: template,
      examples: { duration: "60 min", club: "Padel Norte" },
    }));
  });

  it("[NOTIFICATIONS-MESSAGE-TEMPLATES-27] offers {duration} and {club} with their examples (PAD-836)", async () => {
    render(<Wrapper />);
    for (const key of Object.keys(TEMPLATES) as (keyof MessageTemplates)[]) {
      const badges = screen.getByTestId(`template-variables-${key}`);
      expect(within(badges).getByText("{duration}")).toBeTruthy();
      expect(within(badges).getByText("{club}")).toBeTruthy();
    }
    expect(screen.getByTestId("template-help-field-duration").textContent).toContain("settings.templates.help.fields.duration");
    expect(screen.getByTestId("template-help-field-club").textContent).toContain("settings.templates.help.fields.club");
    await waitFor(() => expect(screen.getByTestId("template-help-example-duration").textContent).toBe("60 min"));
    expect(screen.getByTestId("template-help-example-club").textContent).toBe("Padel Norte");
  });
});

describe("PAD-920 the new engine's templates (notifications.message-templates N3)", () => {
  const rowsIn = (group: string) =>
    Array.from(screen.getByTestId(`template-group-${group}`).querySelectorAll("[data-testid^='template-row-']")).map(
      (el) => el.getAttribute("data-testid"),
    );

  it("[NOTIFICATIONS-MESSAGE-TEMPLATES-19] lists the new engine's editable templates in their groups", () => {
    render(<Wrapper />);
    // The owner's decision: no re-offer, so no `reoffer` template anywhere.
    expect(screen.queryByTestId("template-row-reoffer")).toBeNull();
    const waitingList = rowsIn("waitingList");
    expect(waitingList.indexOf("template-row-waiting_list_added")).toBe(waitingList.indexOf("template-row-waiting_list_invite") + 1);
    expect(rowsIn("addedToClass")).toContain("template-row-side_moved");

    const row = (key: string) => within(screen.getByTestId(`template-row-${key}`));
    row("side_moved").getByText("settings.templates.labels.sideMoved");
    row("waiting_list_added").getByText("settings.templates.descriptions.waitingListAdded");
    row("waiting_list_added").getByText("settings.templates.labels.waitingListAdded");
    row("side_moved").getByText("settings.templates.descriptions.sideMoved");

    // {sideName} is side_moved's own; {side} goes on the re-offer and the placement.
    expect(within(screen.getByTestId("template-variables-side_moved")).getByText("{sideName}")).toBeTruthy();
    expect(within(screen.getByTestId("template-variables-waiting_list_added")).getByText("{side}")).toBeTruthy();
    expect(within(screen.getByTestId("template-variables-invite")).queryByText("{sideName}")).toBeNull();
    // The coach alert is a message to the coach themselves: not editable.
    expect(screen.queryByTestId("template-row-coach_no_candidate")).toBeNull();
  });
});

describe("PAD-928 the removal notices (notifications.message-templates rule 24)", () => {
  it("[NOTIFICATIONS-MESSAGE-TEMPLATES-31] lists the two removal notices in their own group (PAD-928)", () => {
    const onChange = vi.fn();
    render(<MessageTemplatesSection templates={TEMPLATES} onChange={onChange} />);

    const group = screen.getByTestId("template-group-removedFromClass");
    within(group).getByText("settings.templates.groups.removedFromClass");
    const rows = Array.from(group.querySelectorAll("[data-testid^='template-row-']")).map((el) =>
      el.getAttribute("data-testid"),
    );
    expect(rows).toEqual(["template-row-removed_from_class", "template-row-removed_from_series"]);
    // After "Adicionado a uma aula".
    const groups = Array.from(document.querySelectorAll("[data-testid^='template-group-']")).map((el) =>
      el.getAttribute("data-testid"),
    );
    expect(groups.indexOf("template-group-removedFromClass")).toBe(groups.indexOf("template-group-addedToClass") + 1);

    const row = (key: string) => within(screen.getByTestId(`template-row-${key}`));
    row("removed_from_class").getByText("settings.templates.labels.removedFromClass");
    row("removed_from_class").getByText("settings.templates.descriptions.removedFromClass");
    row("removed_from_series").getByText("settings.templates.labels.removedFromSeries");
    row("removed_from_series").getByText("settings.templates.descriptions.removedFromSeries");

    // Every placeholder of rule 3a, and no side-only one.
    for (const key of ["removed_from_class", "removed_from_series"]) {
      const badges = within(screen.getByTestId(`template-variables-${key}`));
      for (const v of ["{name}", "{weekday}", "{date}", "{time}", "{day}", "{club}", "{duration}", "{court}"]) {
        expect(badges.getByText(v)).toBeTruthy();
      }
      expect(badges.queryByText("{side}")).toBeNull();
    }

    // A config from before PAD-928 lacks the keys; an edit hands the new key to the tab's one Save.
    fireEvent.change(within(screen.getByTestId("template-row-removed_from_class")).getByRole("textbox"), {
      target: { value: "Saíste da aula de {day}." },
    });
    expect(onChange).toHaveBeenCalledWith({ ...TEMPLATES, removed_from_class: "Saíste da aula de {day}." });
  });
});

describe("PAD-840 the cancellation notice (notifications.message-templates rule 26)", () => {
  it("[NOTIFICATIONS-MESSAGE-TEMPLATES-35] the cancellation notice is editable with its reason badge", async () => {
    previewTemplate.mockReset().mockImplementation(async (template: string, key?: string) => ({
      text: key === "class_cancelled" ? template.replace("{reason}", "Chuva forte") : template.replace("{reason}", ""),
      examples: { reason: "Chuva forte" },
    }));
    const onChange = vi.fn();
    const templates = { ...TEMPLATES, class_cancelled: "Cancelada. Motivo: {reason}.", invite: "Olá {reason}" };
    render(<MessageTemplatesSection templates={templates} onChange={onChange} />);

    const groups = Array.from(document.querySelectorAll("[data-testid^='template-group-']")).map((el) =>
      el.getAttribute("data-testid"),
    );
    expect(groups.indexOf("template-group-classCancelled")).toBe(groups.indexOf("template-group-removedFromClass") + 1);
    const row = within(screen.getByTestId("template-row-class_cancelled"));
    row.getByText("settings.templates.labels.classCancelled");
    row.getByText("settings.templates.descriptions.classCancelled");

    const badges = within(screen.getByTestId("template-variables-class_cancelled"));
    for (const v of ["{name}", "{weekday}", "{date}", "{time}", "{day}", "{club}", "{duration}", "{court}", "{reason}"])
      expect(badges.getByText(v)).toBeTruthy();
    // Offered under this key only.
    expect(Array.from(document.querySelectorAll("[data-testid^='template-variables-']"))
      .filter((el) => el.textContent?.includes("{reason}")).map((el) => el.getAttribute("data-testid")))
      .toEqual(["template-variables-class_cancelled"]);
    expect(screen.getByTestId("template-help-field-reason")).toBeTruthy();

    await waitFor(() =>
      expect(screen.getByTestId("template-preview-class_cancelled").textContent).toContain("Motivo: Chuva forte."));
    await waitFor(() => expect(screen.getByTestId("template-preview-invite").textContent).not.toContain("Chuva"));

    fireEvent.change(row.getByRole("textbox"), { target: { value: "Aula cancelada: {reason}" } });
    expect(onChange).toHaveBeenCalledWith({ ...templates, class_cancelled: "Aula cancelada: {reason}" });
  });
});

describe("MessageTemplatesSection — the waiting-list confirmation (PAD-940, message-templates rule 28)", () => {
  it("[NOTIFICATIONS-MESSAGE-TEMPLATES-38] the waiting-list confirmation is editable after the offer", () => {
    const onChange = vi.fn();
    const templates = { ...TEMPLATES, waiting_list_confirm: "You're on the waiting list!" };
    render(<MessageTemplatesSection templates={templates} onChange={onChange} />);

    const rows = Array.from(document.querySelectorAll("[data-testid^='template-row-']")).map((el) =>
      el.getAttribute("data-testid"),
    );
    expect(rows.indexOf("template-row-waiting_list_confirm")).toBe(rows.indexOf("template-row-waiting_list_offer") + 1);
    const row = within(screen.getByTestId("template-row-waiting_list_confirm"));
    row.getByText("settings.templates.labels.waitingListConfirm");
    row.getByText("settings.templates.descriptions.waitingListConfirm");
    expect((row.getByRole("textbox") as HTMLTextAreaElement).value).toBe("You're on the waiting list!");

    fireEvent.change(row.getByRole("textbox"), { target: { value: "Ficaste em lista de espera." } });
    expect(onChange).toHaveBeenCalledWith({ ...templates, waiting_list_confirm: "Ficaste em lista de espera." });
  });
});
