import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { invitationLiveAction, patchInvitations } from "@levelup/config";
import type { ClassInstance } from "@levelup/types";

/**
 * calendar.event-detail ND6 (CALENDAR-EVENT-DETAIL-55) on iOS: what the class screen does with a live `notify_sent`
 * or `notification_responded`. The decision is the shared `invitationLiveAction`; this applies it to the screen's
 * cached class (`key`): patch the row on screen, or re-read the class (and open the invited list on a send). It lives
 * here, not in app/class/[id].tsx, so a test can drive it with a real QueryClient. Returns whether it acted.
 */
export function applyLiveInvitationEvent(
  evt: { type?: unknown; payload?: unknown } | null | undefined,
  opts: {
    queryClient: QueryClient;
    key: QueryKey;
    openInstanceId: number | null;
    invalidate: () => void;
    openInvitations: () => void;
  }
): boolean {
  const { queryClient, key } = opts;
  const rowIds = (queryClient.getQueryData<ClassInstance>(key)?.invitations ?? []).map((inv) => inv.id);
  const live = invitationLiveAction(evt, opts.openInstanceId, rowIds);
  if (live === "patch") {
    const { notificationEventId, response } = (evt?.payload ?? {}) as { notificationEventId?: unknown; response?: unknown };
    queryClient.setQueryData<ClassInstance>(key, (old) =>
      // PAD-548 (calendar.event-detail rule 16): the row renders `outcome`; `status` is kept in step.
      old ? { ...old, invitations: patchInvitations(old.invitations ?? [], notificationEventId, String(response)) } : old
    );
    return true;
  }
  if (live === "refetch" || live === "refetch_and_open") {
    opts.invalidate();
    if (live === "refetch_and_open") opts.openInvitations();
    return true;
  }
  return false;
}
