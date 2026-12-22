/**
 * PAD-574 (notifications.semi-auto-approval rule 7a): every queue an approval card shows lists its
 * first APPROVAL_QUEUE_PREVIEW players; "Ver mais" reveals the rest. One copy for both shells.
 * PAD-944: the old bundle grouping helpers are gone; the engine card keeps the preview.
 */
export const APPROVAL_QUEUE_PREVIEW = 5;

/** The rows a list shows: all of them when expanded, else the first APPROVAL_QUEUE_PREVIEW. */
export function approvalQueuePreview<P>(queue: P[], expanded: boolean): { shown: P[]; hidden: number } {
  if (expanded || queue.length <= APPROVAL_QUEUE_PREVIEW) return { shown: queue, hidden: 0 };
  return { shown: queue.slice(0, APPROVAL_QUEUE_PREVIEW), hidden: queue.length - APPROVAL_QUEUE_PREVIEW };
}
