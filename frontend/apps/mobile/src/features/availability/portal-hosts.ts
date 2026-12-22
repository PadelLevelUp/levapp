/**
 * The PortalHosts mounted inside the availability forms' native Modals. A portal dialog or picker draws behind a
 * native Modal on iOS unless it targets a host inside it (rn-code: native-modal-sheet-traps-ios). Kept apart from
 * the sheets so a test that stands a sheet in still reads them.
 */
export const BLOCKER_SHEET_PORTAL_HOST = "blocker-sheet";
/** calendar.student-blockers rule 27: the schedule editor's host, for its save's warning. */
export const SCHEDULE_EDITOR_PORTAL_HOST = "schedule-editor";
