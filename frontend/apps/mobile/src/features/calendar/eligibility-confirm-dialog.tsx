/**
 * PAD-150 — "these students don't meet the bar; add them anyway?" (iOS).
 *
 * Same rule as web's EligibilityConfirmDialog (eligibility.enforcement 7d):
 * one block per failing student, one line per failed rule, through the
 * shared renderer. Confirm proceeds, Cancel aborts and keeps the draft.
 */
import type { EligibilityCheckEntry, SideAskEntry } from "@levelup/types";
import { addPlayerSidesOf, describeIneligible, isOverOnSide, preselectedAddSide, resolveText } from "@levelup/config";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { Pressable, View } from "react-native";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Text } from "@/components/ui/text";

const COPY = {
  add: {
    title: "calendar.eligibilityConfirm.title",
    body: "calendar.eligibilityConfirm.body",
    confirm: "calendar.eligibilityConfirm.confirm",
  },
  invite: {
    title: "calendar.eligibilityConfirm.inviteTitle",
    body: "calendar.eligibilityConfirm.inviteBody",
    confirm: "calendar.eligibilityConfirm.inviteConfirm",
  },
} as const;

export function EligibilityConfirmDialog({
  open,
  ineligible,
  onCancel,
  onConfirm,
  action = "add",
  portalHost,
  sideGone = null,
  sideAsk = [],
}: {
  open: boolean;
  ineligible: EligibilityCheckEntry[];
  onCancel: () => void;
  /** Receives `addPlayerSides` for the asked students (empty when nothing was asked). */
  onConfirm: (addPlayerSides: Record<string, "left" | "right">) => void;
  /** eligibility.enforcement rule 6a (PAD-562): the same dialog for a manual invite, with the
   *  invite verb — "Convidar alunos…?" / "Convidar mesmo assim". */
  action?: "add" | "invite";
  /** A PortalHost name when the dialog must draw on top of a native modal (the notify modal),
   *  as BlockerSheet does; defaults to the root host. */
  portalHost?: string;
  /** classes.join-requests rule 7a (PAD-808), as web: accepting a request whose side has no open
   *  spot left. Alone it is the whole message; with failing students it is added below them. */
  sideGone?: { side: "left" | "right"; name: string } | null;
  /** classes.instance-enrollment rule 16 (PAD-965): students whose side has no open place; the
   *  coach picks the side each is added on, preselected on the open one. */
  sideAsk?: Array<SideAskEntry & { name: string }>;
}) {
  const { t } = useTranslation();
  const [choices, setChoices] = React.useState<Record<string, "left" | "right">>({});
  const askKey = sideAsk.map((e) => `${e.playerId}:${e.openSides.join("")}`).join("|");
  React.useEffect(() => {
    const next: Record<string, "left" | "right"> = {};
    for (const e of sideAsk) {
      const first = preselectedAddSide(e);
      if (first) next[String(e.playerId)] = first;
    }
    setChoices(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askKey]);
  // One entry per verb (eligibility.enforcement rules 6 and 6a): the add dialog's copy, or the
  // invite dialog's — the same sentence with the verb swapped.
  const copy = COPY[action];
  const students = React.useMemo(() => describeIneligible(ineligible), [ineligible]);
  const askOnly = sideAsk.length > 0 && students.length === 0 && sideGone == null;
  const sideOnly = sideGone != null && students.length === 0;
  const sideLine = sideGone
    ? t(sideGone.side === "left" ? "calendar.eligibilityConfirm.sideGoneLeft" : "calendar.eligibilityConfirm.sideGoneRight", { name: sideGone.name })
    : null;

  return (
    <AlertDialog open={open} onOpenChange={(next) => (!next ? onCancel() : null)}>
      <AlertDialogContent testID="eligibility-confirm" portalHost={portalHost}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t(askOnly ? "calendar.eligibilityConfirm.sideAskTitle" : sideOnly ? "calendar.eligibilityConfirm.sideTitle" : copy.title)}</AlertDialogTitle>
          <AlertDialogDescription>{askOnly ? t("calendar.eligibilityConfirm.sideAskBody") : sideOnly ? sideLine : t(copy.body)}</AlertDialogDescription>
        </AlertDialogHeader>
        <View className="gap-2">
          {students.map((s) => (
            <View key={s.playerId} testID="eligibility-confirm-student">
              <Text className="text-sm font-sans-semibold">{s.name}</Text>
              {s.reasons.map((r, i) => (
                <Text key={i} className="text-sm text-muted-foreground" testID="eligibility-confirm-reason">
                  {"• "}
                  {resolveText(t, r)}
                </Text>
              ))}
            </View>
          ))}
          {sideLine && !sideOnly ? (
            <Text className="text-sm" testID="eligibility-confirm-side">
              {sideLine}
            </Text>
          ) : null}
          {sideAsk.map((e) => {
            const key = String(e.playerId);
            const chosen = choices[key];
            return (
              <View key={key} className="gap-1">
                <Text className="text-sm font-sans-semibold">{e.name}</Text>
                <View className="flex-row gap-2">
                  {(["left", "right"] as const).map((side) => (
                    <Pressable
                      key={side}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: chosen === side }}
                      testID={`add-side-ask-${key}-${side}`}
                      onPress={() => setChoices((c) => ({ ...c, [key]: side }))}
                      className={`rounded-md border px-3 py-2 ${chosen === side ? "border-primary bg-primary" : "border-border"}`}
                    >
                      <Text className={`text-sm ${chosen === side ? "text-primary-foreground" : ""}`}>
                        {t(side === "left" ? "calendar.eligibilityConfirm.sideAskLeft" : "calendar.eligibilityConfirm.sideAskRight")}
                      </Text>
                    </Pressable>
                  ))}
                </View>
                {chosen && isOverOnSide(e, chosen) ? (
                  <Text className="text-sm text-muted-foreground" testID={`add-side-ask-over-${key}`}>
                    {t("calendar.eligibilityConfirm.sideAskOver", {
                      side: t(chosen === "left" ? "calendar.eligibilityConfirm.sideAskSideLeft" : "calendar.eligibilityConfirm.sideAskSideRight"),
                    })}
                  </Text>
                ) : null}
              </View>
            );
          })}
        </View>
        <AlertDialogFooter>
          <AlertDialogCancel testID="eligibility-confirm-cancel" onPress={onCancel}>
            <Text>{t("calendar.eligibilityConfirm.cancel")}</Text>
          </AlertDialogCancel>
          <AlertDialogAction testID="eligibility-confirm-proceed" onPress={() => onConfirm(addPlayerSidesOf(choices))}>
            <Text>{t(sideOnly ? "calendar.eligibilityConfirm.sideConfirm" : copy.confirm)}</Text>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
