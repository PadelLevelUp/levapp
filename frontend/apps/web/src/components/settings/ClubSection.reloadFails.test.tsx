/**
 * clubs.join-request CLUBS-JOIN-REQUEST-15: a join request approved or declined when the list cannot be read
 * again reads as done, with a line that the list was not refreshed, never only "could not load". The real
 * toaster is mounted (useToast keeps one toast) and the test reads what it finally shows; `t` returns the key.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// One stable `t`: ClubSection's loaders depend on it, so a new one each render would re-run the mount effect.
const i18nStub = vi.hoisted(() => ({ t: (key: string) => key, i18n: { language: "pt" } }));
vi.mock("react-i18next", () => ({ useTranslation: () => i18nStub }));
const inv = vi.hoisted(() => ({
  getCoachClub: vi.fn(),
  listCoachInvitations: vi.fn(),
  createCoachInvitation: vi.fn(),
  revokeCoachInvitationById: vi.fn(),
}));
vi.mock("@/api/invitations", () => inv);
const clubs = vi.hoisted(() => ({
  listClubJoinRequests: vi.fn(),
  approveClubJoinRequest: vi.fn(),
  rejectClubJoinRequest: vi.fn(),
}));
vi.mock("@/api/clubs", () => clubs);
vi.mock("@/api/courts", () => ({
  listCourts: vi.fn().mockResolvedValue([]),
  createCourt: vi.fn(),
  deleteCourt: vi.fn(),
  renameCourt: vi.fn(),
  reorderCourts: vi.fn(),
}));

import { Toaster } from "@/components/ui/toaster";
import { ClubSection } from "./ClubSection";

const request = { id: 3, coachId: 9, coachName: "Coach Nove", requestedAt: "2026-12-01T10:00:00Z", status: "pending" };

afterEach(() => vi.clearAllMocks());

function renderSection() {
  inv.getCoachClub.mockResolvedValue({ id: 1, name: "E2E Club" });
  inv.listCoachInvitations.mockResolvedValue([]);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Toaster />
      <ClubSection />
    </QueryClientProvider>
  );
}

const shown = (text: string) => screen.queryAllByText(text).length > 0;

describe("a join-request decision that worked says so even when the list cannot be read again", () => {
  it("[CLUBS-JOIN-REQUEST-15] an approval, then a failed reload: the approval's toast with the not-refreshed line", async () => {
    clubs.listClubJoinRequests.mockResolvedValueOnce([request]).mockRejectedValueOnce(new Error("reload down"));
    clubs.approveClubJoinRequest.mockResolvedValue(undefined);
    renderSection();
    fireEvent.click(await screen.findByTestId(`club-join-approve-${request.id}`));

    await waitFor(() => expect(clubs.listClubJoinRequests).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(shown("settings.club.joinRequests.approved")).toBe(true));
    expect(shown("common.listNotRefreshed")).toBe(true);
    expect(shown("settings.club.joinRequests.loadFailed")).toBe(false);
  });

  it("[CLUBS-JOIN-REQUEST-15] a decline, then a failed reload: the decline's toast with the not-refreshed line", async () => {
    clubs.listClubJoinRequests.mockResolvedValueOnce([request]).mockRejectedValueOnce(new Error("reload down"));
    clubs.rejectClubJoinRequest.mockResolvedValue(undefined);
    renderSection();
    fireEvent.click(await screen.findByTestId(`club-join-decline-${request.id}`));

    await waitFor(() => expect(clubs.listClubJoinRequests).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(shown("settings.club.joinRequests.declined")).toBe(true));
    expect(shown("common.listNotRefreshed")).toBe(true);
    expect(shown("settings.club.joinRequests.loadFailed")).toBe(false);
  });
});
