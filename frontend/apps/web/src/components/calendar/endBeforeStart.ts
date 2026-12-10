/**
 * classes.create rule 8f (CLASSES-CREATE-27): an end at or before the start is refused with a title
 * that names it. The same toast serves the form's own refusal (rules 8b, 8c; classes.edit rule 7b)
 * and the server's 400 `end_before_start` (rule 8e), which otherwise read as a generic failure.
 */
export const END_BEFORE_START = "end_before_start";

export function isEndBeforeStartRefusal(err: unknown): boolean {
  return (err as { response?: { data?: { code?: unknown } } } | null)?.response?.data?.code === END_BEFORE_START;
}

export function endBeforeStartToast(t: (key: string) => string) {
  return {
    variant: "destructive" as const,
    title: t("calendar.addClass.endBeforeStartTitle"),
    description: t("calendar.addClass.endBeforeStart"),
  };
}
