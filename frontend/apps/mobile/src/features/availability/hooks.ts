import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as availabilityApi from "@levelup/api/src/resources/availability";
import type { BlockerInput } from "@levelup/api/src/resources/availability";
import { queryKeys } from "@levelup/hooks";

/**
 * Mutations for student availability blockers (PAD-28), wrapping the
 * @levelup/api resource. The list query itself comes from @levelup/hooks
 * (useAvailabilityBlockers); each mutation invalidates it.
 */

/**
 * The list is read again before the mutation resolves (onSuccess returns the promise, which `mutateAsync`
 * awaits), so the screen can tell whether the reload after an action worked (calendar.student-blockers
 * CALENDAR-STUDENT-BLOCKERS-34). `invalidateQueries` never throws on a failed refetch: the query keeps its
 * data and its status reads "error".
 */
function useBlockersInvalidation() {
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({
      queryKey: queryKeys.availabilityBlockers,
    });
}

/** Whether the last read of the blockers list failed (the list on screen is what was there before). */
export function useBlockersListStale() {
  const queryClient = useQueryClient();
  return () => queryClient.getQueryState(queryKeys.availabilityBlockers)?.status === "error";
}

export function useCreateBlocker() {
  const invalidate = useBlockersInvalidation();
  return useMutation({
    mutationFn: (data: BlockerInput) => availabilityApi.createBlocker(data),
    onSuccess: () => invalidate(),
  });
}

export function useUpdateBlocker() {
  const invalidate = useBlockersInvalidation();
  return useMutation({
    mutationFn: ({ id, data }: { id: number; data: BlockerInput }) =>
      availabilityApi.updateBlocker(id, data),
    onSuccess: () => invalidate(),
  });
}

export function useDeleteBlocker() {
  const invalidate = useBlockersInvalidation();
  return useMutation({
    // DELETE /app/availability_blockers/<id> with {scope: "all"} — recurring
    // blockers are removed for all occurrences, mirroring the web page.
    mutationFn: (id: number) => availabilityApi.deleteBlocker(id),
    onSuccess: () => invalidate(),
  });
}
