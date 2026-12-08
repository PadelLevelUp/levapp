import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { MessageSquare } from "lucide-react";

import type { MessageTemplates } from "@/types";

import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { TemplateHelp, TemplatePreview } from "@/components/settings/TemplateHelp";

// notifications.message-templates rule 3a (PAD-670): every template takes the same vocabulary, so a
// field typed into ANY template is replaced when the message is sent. {type}, {date} (dd/mm) and
// {court} are PAD-430's; {day} (PAD-549) says the day naturally; {class} (the title) and {when} came
// with the "added to class" messages (PAD-489); {duration} ("90 min") and {club} are PAD-836's (rules 21-23).
const CLASS_VARIABLES = [
  "{name}", "{level}", "{weekday}", "{time}", "{day}", "{type}", "{date}", "{court}", "{duration}", "{club}",
  "{class}", "{when}",
];

// PAD-446 (rule 16): {side} names the spot's side, on the waiting-list invitation only.
// PAD-920 (new-engine section N2): also on the waiting-list placement; `side_moved` carries the bare
// side word, {sideName}, instead.
const SIDE_VARIABLE_KEYS: (keyof MessageTemplates)[] = ["waiting_list_invite", "waiting_list_added"];

const variablesFor = (key: keyof MessageTemplates): string[] => {
  if (key === "side_moved") return [...CLASS_VARIABLES, "{sideName}"];
  // PAD-840 (rule 25): {reason} is filled in the cancellation notice only.
  if (key === "class_cancelled") return [...CLASS_VARIABLES, "{reason}"];
  return SIDE_VARIABLE_KEYS.includes(key) ? [...CLASS_VARIABLES, "{side}"] : CLASS_VARIABLES;
};

const LABEL_KEYS: Record<keyof MessageTemplates, string> = {
  invite: "settings.templates.labels.invite",
  confirm: "settings.templates.labels.confirm",
  decline: "settings.templates.labels.decline",
  spot_filled: "settings.templates.labels.spotFilled",
  reminder: "settings.templates.labels.reminder",
  reminder_followup: "settings.templates.labels.reminderFollowup",
  reminder_confirmed: "settings.templates.labels.reminderConfirmed",
  reminder_declined: "settings.templates.labels.reminderDeclined",
  waiting_list_offer: "settings.templates.labels.waitingListOffer",
  waiting_list_confirm: "settings.templates.labels.waitingListConfirm",
  waiting_list_invite: "settings.templates.labels.waitingListInvite",
  added_to_class: "settings.templates.labels.addedToClass",
  added_to_class_coming: "settings.templates.labels.addedToClassComing",
  waiting_list_added: "settings.templates.labels.waitingListAdded",
  side_moved: "settings.templates.labels.sideMoved",
  removed_from_class: "settings.templates.labels.removedFromClass",
  removed_from_series: "settings.templates.labels.removedFromSeries",
  class_cancelled: "settings.templates.labels.classCancelled",
};

const DESCRIPTION_KEYS: Record<keyof MessageTemplates, string> = {
  invite: "settings.templates.descriptions.invite",
  confirm: "settings.templates.descriptions.confirm",
  decline: "settings.templates.descriptions.decline",
  spot_filled: "settings.templates.descriptions.spotFilled",
  reminder: "settings.templates.descriptions.reminder",
  reminder_followup: "settings.templates.descriptions.reminderFollowup",
  reminder_confirmed: "settings.templates.descriptions.reminderConfirmed",
  reminder_declined: "settings.templates.descriptions.reminderDeclined",
  waiting_list_offer: "settings.templates.descriptions.waitingListOffer",
  waiting_list_confirm: "settings.templates.descriptions.waitingListConfirm",
  waiting_list_invite: "settings.templates.descriptions.waitingListInvite",
  added_to_class: "settings.templates.descriptions.addedToClass",
  added_to_class_coming: "settings.templates.descriptions.addedToClassComing",
  waiting_list_added: "settings.templates.descriptions.waitingListAdded",
  side_moved: "settings.templates.descriptions.sideMoved",
  removed_from_class: "settings.templates.descriptions.removedFromClass",
  removed_from_series: "settings.templates.descriptions.removedFromSeries",
  class_cancelled: "settings.templates.descriptions.classCancelled",
};

const GROUPS: { labelKey: string; keys: (keyof MessageTemplates)[] }[] = [
  {
    labelKey: "settings.templates.groups.reminders",
    keys: ["reminder", "reminder_followup", "reminder_confirmed", "reminder_declined"],
  },
  {
    labelKey: "settings.templates.groups.invitations",
    keys: ["invite", "confirm", "decline", "spot_filled"],
  },
  {
    labelKey: "settings.templates.groups.waitingList",
    // PAD-940 (rule 28): the confirmation after a yes to the offer, so a coach can see and translate it.
    keys: ["waiting_list_offer", "waiting_list_confirm", "waiting_list_invite", "waiting_list_added"],
  },
  {
    // PAD-489: editable like the others; the "counted as coming" one is sent for a class
    // created after its reminder time (notifications.reminders rule 22).
    labelKey: "settings.templates.groups.addedToClass",
    // PAD-920 (N3): `side_moved` tells a both-sides student their final side. The coach alert
    // (`coach_no_candidate`) is a message to the coach themselves and is not editable.
    keys: ["added_to_class", "added_to_class_coming", "side_moved"],
  },
  {
    // PAD-928 (rule 24): the coach took the student off one date, or off a recurring class.
    labelKey: "settings.templates.groups.removedFromClass",
    keys: ["removed_from_class", "removed_from_series"],
  },
  {
    // PAD-840 (rule 26): the coach cancelled a class.
    labelKey: "settings.templates.groups.classCancelled",
    keys: ["class_cancelled"],
  },
];

interface Props {
  templates: MessageTemplates;
  onChange: (templates: MessageTemplates) => void;
}

/**
 * settings.explicit-save (PAD-506): controlled — the engine card holds the templates with the rest of
 * the tab (this section unmounts when collapsed) and sends them with the tab's one Save.
 */
export function MessageTemplatesSection({ templates, onChange }: Props) {
  const { t } = useTranslation();
  const local = templates;
  const setLocal = (next: (prev: MessageTemplates) => MessageTemplates) => onChange(next(templates));
  const textareaRefs = useRef<Partial<Record<keyof MessageTemplates, HTMLTextAreaElement | null>>>({});

  const insertVariable = (key: keyof MessageTemplates, variable: string) => {
    const textarea = textareaRefs.current[key];
    if (!textarea) return;
    // PAD-489: a key a config from before it may not hold; the server answers its default then.
    const current = local[key] ?? "";
    const start = textarea.selectionStart ?? current.length;
    const end = textarea.selectionEnd ?? current.length;
    const newValue = current.slice(0, start) + variable + current.slice(end);
    setLocal((prev) => ({ ...prev, [key]: newValue }));
    requestAnimationFrame(() => {
      textarea.focus();
      const pos = start + variable.length;
      textarea.setSelectionRange(pos, pos);
    });
  };

  return (
    <div className="space-y-4">
      {/* PAD-549: how a template is built, every field with an example. */}
      <TemplateHelp />
      {GROUPS.map((group) => (
        <div key={group.labelKey} data-testid={`template-group-${group.labelKey.split(".").pop()}`}>
          <p className="text-sm font-medium mt-4 mb-2">{t(group.labelKey)}</p>
          <div className="space-y-4">
            {group.keys.map((key) => (
              <div key={key} className="space-y-1.5" data-testid={`template-row-${key}`}>
                <Label className="text-sm font-medium flex items-center gap-1.5">
                  <MessageSquare className="w-3.5 h-3.5 text-muted-foreground" />
                  {t(LABEL_KEYS[key])}
                </Label>
                <p className="text-xs text-muted-foreground mt-0.5">{t(DESCRIPTION_KEYS[key])}</p>
                <Textarea
                  ref={(el) => { textareaRefs.current[key] = el; }}
                  value={local[key] ?? ""}
                  onChange={(e) => setLocal((prev) => ({ ...prev, [key]: e.target.value }))}
                  rows={2}
                  className="text-sm resize-none"
                />
                {/* PAD-549 / PAD-670: the live preview with example values, under every field. */}
                <TemplatePreview template={local[key] ?? ""} templateKey={key} />
                <div className="flex flex-wrap gap-1 pt-0.5" data-testid={`template-variables-${key}`}>
                  {variablesFor(key).map((v) => (
                    <Badge
                      key={v}
                      variant="secondary"
                      className="cursor-pointer font-mono text-[10px] px-1.5 py-0.5"
                      onClick={() => insertVariable(key, v)}
                    >
                      {v}
                    </Badge>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
