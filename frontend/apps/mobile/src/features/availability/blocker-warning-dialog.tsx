/**
 * calendar.student-blockers rule 27 (the owner's words of 20 Dec 2026): before a save that will mark the student's
 * own classes "Não vai", ONE dialog lists them and asks. "Sim, guardar" sends the save; "Não" (or dismissing the
 * dialog) sends nothing. The order (preview, ask, save) is the shared `saveAfterWarning` in `@levelup/config`.
 * Used by the Disponibilidade tab, the setup guide's schedule step and editor and the calendar's block screen;
 * twin of web's `components/availability/BlockerWarningDialog.tsx`.
 */
import * as React from "react";
import { useTranslation } from "react-i18next";
import { ScrollView } from "react-native";
import {
  BLOCK_MARK_SELF_UNDO_MINUTES,
  saveAfterWarning,
  warningBodyKey,
  warningLineParts,
  type GuardedSave,
  type SaveKind,
  type SaveWarning,
} from "@levelup/config";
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
import { nativeLocaleTag } from "@/lib/native-locale";

type Asking = Extract<SaveWarning, { ask: true }>;

export function useBlockerSaveWarning(): {
  /** Preview, ask when the save would mark classes, then save; `{saved: false}` when the student said no. */
  guard: <T>(
    preview: () => Promise<{ classesToMark?: unknown } | null | undefined>,
    save: () => Promise<T>,
    /**
     * The PortalHost of the native Modal the form sits in (the block sheet, the schedule editor): a portal dialog
     * draws behind a native Modal on iOS otherwise (rn-code: native-modal-sheet-traps-ios). Omitted: the root host.
     */
    options?: { portalHost?: string; kind?: SaveKind }
  ) => Promise<GuardedSave<T>>;
  dialog: React.ReactNode;
} {
  const { t, i18n } = useTranslation();
  const [asking, setAsking] = React.useState<Asking | null>(null);
  const [host, setHost] = React.useState<string | undefined>(undefined);
  const answer = React.useRef<((yes: boolean) => void) | null>(null);

  const ask = React.useCallback(
    (warning: Asking) =>
      new Promise<boolean>((resolve) => {
        answer.current = (yes) => {
          answer.current = null;
          setAsking(null);
          resolve(yes);
        };
        setAsking(warning);
      }),
    []
  );

  const guard = React.useCallback(
    <T,>(
      preview: () => Promise<{ classesToMark?: unknown } | null | undefined>,
      save: () => Promise<T>,
      options?: { portalHost?: string; kind?: SaveKind }
    ) => {
      setHost(options?.portalHost);
      return saveAfterWarning(preview, ask, save, options?.kind ?? "new");
    },
    [ask]
  );

  const tag = nativeLocaleTag(i18n?.language);
  const dialog = (
    <AlertDialog
      open={asking !== null}
      onOpenChange={(open) => {
        // Dismissing the dialog any other way is "Não": nothing is sent.
        if (!open) answer.current?.(false);
      }}
    >
      <AlertDialogContent testID="blocker-warning-dialog" portalHost={host}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("availability.warning.title")}</AlertDialogTitle>
          <AlertDialogDescription testID="blocker-warning-body">
            {t(warningBodyKey(asking ?? { kind: "new" }), { count: asking?.count ?? 0 })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ScrollView style={{ maxHeight: 240 }} testID="blocker-warning-list">
          {(asking?.classes ?? []).map((c, index) => (
            <Text key={`${c.model}-${c.originalId}-${c.date}`} className="py-0.5 text-sm" testID={`blocker-warning-item-${index}`}>
              {t("availability.warning.item", warningLineParts(c, tag))}
            </Text>
          ))}
        </ScrollView>
        <Text className="text-sm text-muted-foreground" testID="blocker-warning-later">
          {t("availability.warning.later", { minutes: BLOCK_MARK_SELF_UNDO_MINUTES })}
        </Text>
        <AlertDialogFooter>
          <AlertDialogCancel testID="blocker-warning-cancel" onPress={() => answer.current?.(false)}>
            <Text>{t("availability.warning.cancel")}</Text>
          </AlertDialogCancel>
          <AlertDialogAction testID="blocker-warning-confirm" onPress={() => answer.current?.(true)}>
            <Text>{t("availability.warning.confirm")}</Text>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { guard, dialog };
}
