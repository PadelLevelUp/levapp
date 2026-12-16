/**
 * PAD-659 (`calendar.event-detail` rule 22): the coach's participant list is compact and
 * grouped — Vão, Por responder, Não vão — each ordered by side then name, with no level and no
 * state word on a row. The grouping itself is `@levelup/config`'s (tested there); these tests pin
 * what the web list renders from it.
 */
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { ParticipantGroups } from "./ParticipantGroups";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && "count" in opts ? `${key}:${opts.count}` : opts && "name" in opts ? `${key}:${opts.name}` : key,
    i18n: { language: "pt" },
  }),
}));

const participants = [
  { id: "1", userId: "11", user: { name: "Ana Lopes" } },
  { id: "2", userId: "12", user: { name: "Bruno Reis" } },
  { id: "3", userId: "13", user: { name: "Carla Mota" } },
];
const presences = [
  { playerId: "1", attendanceState: "coming" },
  { playerId: "2", attendanceState: "attended" },
  { playerId: "3", attendanceState: "not_coming" },
];
const roster = [
  { playerId: "1", name: "Ana Lopes", side: "left", level: { label: "3+" } },
  { playerId: "2", name: "Bruno Reis", side: "both", level: { label: "4" } },
  { playerId: "3", name: "Carla Mota" },
];

function renderList(onOpen = vi.fn()) {
  render(
    <ParticipantGroups
      participants={participants as never}
      presences={presences as never}
      roster={roster as never}
      onOpen={onOpen}
    />
  );
  return onOpen;
}

describe("ParticipantGroups (rule 22)", () => {
  it("[CALENDAR-EVENT-DETAIL-5] renders the non-empty groups in order with their counts", () => {
    renderList();
    const groups = screen.getAllByTestId("participant-group");
    expect(groups.map((g) => g.getAttribute("data-group"))).toEqual(["going", "not_going"]);
    expect(within(groups[0]).getByText("calendar.participants.group.going:2")).toBeTruthy();
    expect(within(groups[1]).getByText("calendar.participants.group.not_going:1")).toBeTruthy();
  });

  it("[CALENDAR-EVENT-DETAIL-1] orders a group by side and keeps the stored state on the row", () => {
    renderList();
    const going = screen.getAllByTestId("participant-group")[0];
    const rows = within(going).getAllByTestId(/^participant-row-/);
    expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual(["participant-row-2", "participant-row-1"]);
    expect(rows[0].getAttribute("data-state")).toBe("attended");
  });

  it("[CALENDAR-EVENT-DETAIL-1] shows the side chip with its long form as the tooltip, and no level or state word", () => {
    renderList();
    const row = screen.getByTestId("participant-row-1");
    const chip = within(row).getByTestId("participant-side");
    expect(chip.textContent).toBe("calendar.participants.sideShort.left");
    expect(chip.getAttribute("title")).toBe("calendar.participants.sideLong.left");
    expect(row.textContent).not.toContain("3+");
    expect(within(row).queryByTestId("attendance-state")).toBeNull();
    expect(within(screen.getByTestId("participant-row-3")).queryByTestId("participant-side")).toBeNull();
  });

  it("a both player of a full class reads Ambos → esquerda (PAD-672 slice 3); without one, today's label", () => {
    const withAssigned = presences.map((p) => (p.playerId === "2" ? { ...p, assignedSide: "left" } : p));
    render(
      <ParticipantGroups
        participants={participants as never}
        presences={withAssigned as never}
        roster={roster as never}
        onOpen={vi.fn()}
      />
    );
    const chip = within(screen.getByTestId("participant-row-2")).getByTestId("participant-side");
    expect(chip.textContent).toBe("calendar.participants.sideShort.both_left");
    expect(chip.getAttribute("title")).toBe("calendar.participants.sideLong.both_left");
    expect(chip.getAttribute("data-side-assigned")).toBe("left");
    // A left player with no assignedSide keeps today's label.
    const left = within(screen.getByTestId("participant-row-1")).getByTestId("participant-side");
    expect(left.textContent).toBe("calendar.participants.sideShort.left");
  });

  it("[CLASSES-INSTANCE-ENROLLMENT-42] a left player placed on a right spot reads Esq → Dir; on the left, today's label", () => {
    const onRight = presences.map((p) => (p.playerId === "1" ? { ...p, assignedSide: "right" } : p));
    const { unmount } = render(
      <ParticipantGroups participants={participants as never} presences={onRight as never} roster={roster as never} onOpen={vi.fn()} />
    );
    const chip = within(screen.getByTestId("participant-row-1")).getByTestId("participant-side");
    expect(chip.textContent).toBe("calendar.participants.sideShort.left_right");
    expect(chip.getAttribute("title")).toBe("calendar.participants.sideLong.left_right");
    expect(chip.getAttribute("data-side-assigned")).toBe("right");
    unmount();
    const onLeft = presences.map((p) => (p.playerId === "1" ? { ...p, assignedSide: "left" } : p));
    render(
      <ParticipantGroups participants={participants as never} presences={onLeft as never} roster={roster as never} onOpen={vi.fn()} />
    );
    const same = within(screen.getByTestId("participant-row-1")).getByTestId("participant-side");
    expect(same.textContent).toBe("calendar.participants.sideShort.left");
    expect(same.getAttribute("data-side-assigned")).toBeNull();
  });

  it("[CALENDAR-EVENT-DETAIL-7] opens the pop-up from the name or avatar button, not from the chip", () => {
    const onOpen = renderList();
    fireEvent.click(within(screen.getByTestId("participant-row-1")).getByTestId("participant-side"));
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("participant-open-1"));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen.mock.calls[0][0].playerId).toBe("1");
    expect(screen.getByTestId("participant-open-1").getAttribute("aria-label")).toBe(
      "calendar.participants.openProfile:Ana Lopes"
    );
  });
});

/**
 * PAD-976 (`calendar.event-detail` rule 32): the row of a student who let themselves in carries a mark.
 * Expected failure (`it.fails`) until the code lands; remove `.fails` in that change.
 */
describe("ParticipantGroups (rule 32)", () => {
  it.fails("[CALENDAR-EVENT-DETAIL-59] a self-joined row shows the mark", () => {
    const marked = presences.map((p) => (p.playerId === "1" ? { ...p, joinedByRequest: true } : p));
    render(
      <ParticipantGroups
        participants={participants as never}
        presences={marked as never}
        roster={roster as never}
        onOpen={vi.fn()}
      />
    );
    const mark = within(screen.getByTestId("participant-row-1")).getByTestId("participant-joined-by-request");
    expect(mark.textContent).toBe("calendar.participants.joinedByRequest");
    expect(mark.getAttribute("title")).toBe("calendar.participants.joinedByRequestHint");
    expect(within(screen.getByTestId("participant-row-1")).getByTestId("participant-side")).toBeTruthy();
    expect(screen.getAllByTestId("participant-joined-by-request")).toHaveLength(1);
  });
});
