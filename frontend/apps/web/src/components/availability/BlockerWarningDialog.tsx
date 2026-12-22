/**
 * calendar.student-blockers rule 27 (the owner's words of 20 Dec 2026): before a save that will mark the student's
 * own classes "Não vai", ONE dialog lists them and asks. "Sim, guardar" sends the save; "Não" (or closing the
 * dialog) sends nothing. The order (preview, ask, save) is the shared `saveAfterWarning` in `@levelup/config`.
 * Used by the Disponibilidade tab, the setup guide's schedule step and editor, the calendar's block sheet and the
 * calendar's drag; twin of iOS's `features/availability/blocker-warning-dialog.tsx`.
 */
import { useCallback, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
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

type Asking = Extract<SaveWarning, { ask: true }>;

export function useBlockerSaveWarning(): {
  /** Preview, ask when the save would mark classes, then save; `{saved: false}` when the student said no. */
  guard: <T>(
    preview: () => Promise<{ classesToMark?: unknown } | null | undefined>,
    save: () => Promise<T>,
    /** "change" for a save of a block the student already has: its own sentence (rule 27). */
    options?: { kind?: SaveKind }
  ) => Promise<GuardedSave<T>>;
  dialog: ReactNode;
} {
  const { t, i18n } = useTranslation();
  const [asking, setAsking] = useState<Asking | null>(null);
  const answer = useRef<((yes: boolean) => void) | null>(null);

  const ask = useCallback(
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

  const guard = useCallback(
    <T,>(
      preview: () => Promise<{ classesToMark?: unknown } | null | undefined>,
      save: () => Promise<T>,
      options?: { kind?: SaveKind }
    ) => saveAfterWarning(preview, ask, save, options?.kind ?? "new"),
    [ask]
  );

  const lang = i18n?.language ?? "pt";
  const dialog = (
    <AlertDialog
      open={asking !== null}
      onOpenChange={(open) => {
        // Closing the dialog any other way is "Não": nothing is sent.
        if (!open) answer.current?.(false);
      }}
    >
      <AlertDialogContent data-testid="blocker-warning-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("availability.warning.title")}</AlertDialogTitle>
          <AlertDialogDescription data-testid="blocker-warning-body">
            {t(warningBodyKey(asking ?? { kind: "new" }), { count: asking?.count ?? 0 })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="max-h-60 space-y-1 overflow-y-auto text-sm" data-testid="blocker-warning-list">
          {(asking?.classes ?? []).map((c, index) => (
            <li key={`${c.model}-${c.originalId}-${c.date}`} data-testid={`blocker-warning-item-${index}`}>
              {t("availability.warning.item", warningLineParts(c, lang))}
            </li>
          ))}
        </ul>
        <p className="text-sm text-muted-foreground" data-testid="blocker-warning-later">
          {t("availability.warning.later", { minutes: BLOCK_MARK_SELF_UNDO_MINUTES })}
        </p>
        <AlertDialogFooter>
          <AlertDialogCancel data-testid="blocker-warning-cancel" onClick={() => answer.current?.(false)}>
            {t("availability.warning.cancel")}
          </AlertDialogCancel>
          <AlertDialogAction data-testid="blocker-warning-confirm" onClick={() => answer.current?.(true)}>
            {t("availability.warning.confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { guard, dialog };
}
