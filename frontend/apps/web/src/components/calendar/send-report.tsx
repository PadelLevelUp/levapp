import { toast } from "sonner";

/**
 * notifications.class-reminders-manual MANUAL-8 and notifications.manual MANUAL-22: the outcome of a send
 * (reminders from the class sheet, or invitations from the Notificar picker) is ONE sonner toast holding
 * every line. Several toasts raised at once lost lines: sonner's stack shows only its front toast, hides
 * any past three, and times them all out together, and the open class sheet (a modal) keeps the stack from
 * being hovered open (real browser, build-41 pass).
 */
export type SendReport = {
  variant: "success" | "warning";
  title: string;
  /** Every other line, in order, each shown on its own line. */
  rest: string[];
  duration: number;
};

export const SEND_REPORT_BASE_MS = 4000;
export const SEND_REPORT_PER_LINE_MS = 1500;
export const SEND_REPORT_MAX_MS = 12000;

/**
 * `causes`: one line per cause, each naming its students, in the screen's order. `sentLine`: the "sent to N"
 * line, or null when nothing is to be said about it. The title is the sent line when there is one, else the
 * first cause; warning when any cause is present, else success.
 */
export function sendReport(causes: string[], sentLine: string | null): SendReport | null {
  const lines = sentLine ? [sentLine, ...causes] : causes;
  if (lines.length === 0) return null;
  const [title, ...rest] = lines;
  return {
    variant: causes.length > 0 ? "warning" : "success",
    title,
    rest,
    duration: Math.min(SEND_REPORT_BASE_MS + SEND_REPORT_PER_LINE_MS * rest.length, SEND_REPORT_MAX_MS),
  };
}

/** Raise the report as one sonner toast; its other lines are a small list, one element per line. */
export function showSendReport(report: SendReport | null): void {
  if (!report) return;
  toast[report.variant](report.title, {
    duration: report.duration,
    description: report.rest.length ? (
      <ul className="mt-1 space-y-0.5" data-testid="send-report-lines">
        {report.rest.map((line, index) => (
          <li key={`${index}-${line}`}>{line}</li>
        ))}
      </ul>
    ) : undefined,
  });
}
