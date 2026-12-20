/**
 * calendar.student-blockers rule 27: the web calendar's drag of a block. A student's own blocker
 * (`blocksAutoInvitations`, the flag rule 19 reads) reads the drag's preview first and asks when it would mark
 * classes; any other block moves at once, with no preview read. Resolves false on "Não": nothing was sent, and the
 * card, which never moved (the drop is not optimistic), stays where it was.
 */
import type { GuardedSave, SaveKind } from "@levelup/config";
import { previewRescheduleBlock, rescheduleCalendarBlock } from "@/api/calendar";

export type BlockMove = { occDate: string; newDate: string; newStartTime: string; newEndTime: string; scope: "single" | "future" };

export async function rescheduleBlock(
  event: { originalId: unknown; blocksAutoInvitations?: boolean },
  body: BlockMove,
  guard: <T>(
    preview: () => Promise<{ classesToMark?: unknown } | null | undefined>,
    save: () => Promise<T>,
    options?: { kind?: SaveKind }
  ) => Promise<GuardedSave<T>>
): Promise<boolean> {
  const id = event.originalId as number;
  const move = () => rescheduleCalendarBlock(id, body);
  if (event.blocksAutoInvitations !== true) {
    await move();
    return true;
  }
  return (await guard(() => previewRescheduleBlock(id, body), move, { kind: "change" })).saved;
}
