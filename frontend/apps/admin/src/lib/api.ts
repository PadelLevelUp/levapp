// admin.foundation (PAD-531): the console's only HTTP client. Same origin everywhere
// (admin.levapp.app → /admin/api on the host nginx; the Vite proxy locally), token in
// sessionStorage for the tab (rule 3: 12 h, no refresh), and a 401 ends the session.

export const TOKEN_KEY = "levapp-admin-token";
export const SESSION_KEY = "levapp-admin-session";
export const UNAUTHORIZED_EVENT = "levapp-admin:unauthorized";

export type AdminRoleName = "owner" | "operator" | "support";

export interface AdminSession {
  email: string;
  role: AdminRoleName;
  roleId: number;
  expiresAt: string;
}

export class ApiError extends Error {
  status: number;
  code: string;
  retryAfterSeconds?: number;
  /** admin.finance rule 5: the field a 400 INVALID_COST names. */
  field?: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function storage(): Storage | null {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : null;
  } catch {
    return null;
  }
}

export function getToken(): string | null {
  return storage()?.getItem(TOKEN_KEY) ?? null;
}

export function readSession(): AdminSession | null {
  const raw = storage()?.getItem(SESSION_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as AdminSession;
    if (new Date(parsed.expiresAt).getTime() <= Date.now()) {
      clearSession();
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function storeSession(token: string, session: AdminSession) {
  storage()?.setItem(TOKEN_KEY, token);
  storage()?.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearSession() {
  storage()?.removeItem(TOKEN_KEY);
  storage()?.removeItem(SESSION_KEY);
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  auth?: boolean;
  fetchImpl?: typeof fetch;
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = "GET", body, auth = true, fetchImpl = fetch } = options;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const token = auth ? getToken() : null;
  if (token) headers.Authorization = `Bearer ${token}`;
  let response: Response;
  try {
    response = await fetchImpl(`/admin/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "NETWORK");
  }
  const text = await response.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    // an HTML or empty error body (a 410 from the proxy, say): the status alone tells the story
    if (response.ok) throw new ApiError(response.status, "BAD_BODY");
  }
  if (!response.ok) {
    const code = typeof data.error === "string" ? data.error : `HTTP_${response.status}`;
    if (response.status === 401 && auth) {
      clearSession();
      if (typeof window !== "undefined") window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    }
    const err = new ApiError(response.status, code);
    if (typeof data.retryAfterSeconds === "number") err.retryAfterSeconds = data.retryAfterSeconds;
    if (typeof data.field === "string") err.field = data.field;
    throw err;
  }
  return data as T;
}

// ── resources ─────────────────────────────────────────────────────────────────

export interface AuthConfig {
  googleClientId: string;
  configured: boolean;
  staffDomain: string;
}

// ── admin.work-dashboard (PAD-555) ──
export type WorkSource<T> =
  | ({ status: "ok" } & T)
  | { status: "not_configured"; missing: string }
  | { status: "unavailable"; lastOkAt: string | null }
  | { status: "retired" };
export interface WorkTicket {
  id: string; title: string; summary: string; state: string | null; stateType: string | null;
  priority: number; assignee: string | null; createdAt: string | null; url: string | null;
}
export interface WorkDoneTicket { id: string; title: string; completedAt: string | null; url: string | null }
export interface WorkMergedPr {
  number: number; title: string; url: string; base: string; mergedAt: string; where: "staging" | "production"; tickets: string[];
}
export interface WorkOpenPr {
  number: number; title: string; url: string; base: string; draft: boolean;
  checks: "success" | "failure" | "pending" | null; tickets: string[];
}
export interface WorkDeploy { status: string | null; conclusion: string | null; sha: string; createdAt: string | null; url: string | null }
export interface WorkAnswer {
  fetchedAt: string;
  linear: WorkSource<{ open: WorkTicket[]; done: WorkDoneTicket[]; truncated?: { open: boolean; done: boolean } }>;
  github: WorkSource<{
    merged: WorkMergedPr[]; open: WorkOpenPr[]; deploys: { staging: WorkDeploy[]; production: WorkDeploy[] };
    truncated?: { merged: boolean; open: boolean };
  }>;
  // PAD-646 (rules 9–11).
  testflight: WorkSource<{ builds: WorkBuild[] }>;
  bugs: WorkSource<{ open: WorkBug[]; counts: { open: Record<string, number>; resolved: number }; unparsed: number }>;
  ci: WorkSource<{ workflows: WorkCiWorkflow[] }>;
}
export interface WorkBuild {
  build: string | null; version: string | null; uploadedAt: string | null; processingState: string | null;
  expired: boolean; internalState: string | null; externalState: string | null; whatToTest: string;
}
export interface WorkBug { id: string; title: string; type: string; severity: string; status: string; url: string }
export interface WorkCiLane {
  name: string; latestMinutes: number; medianMinutes: number; longestMinutes: number; timeoutMinutes: number; nearLimit: boolean;
}
export interface WorkCiWorkflow { workflow: string; runs: number; failureRate: number | null; lanes: WorkCiLane[] }

export const adminApi = {
  authConfig: () => api<AuthConfig>("/auth/config", { auth: false }),
  signIn: (credential: string) =>
    api<{ token: string; expiresAt: string; role: AdminRoleName; email: string; roleId: number }>(
      "/auth/google",
      { method: "POST", body: { credential }, auth: false },
    ),
  signOut: () => api<{ ok: boolean }>("/auth/logout", { method: "POST" }),
  me: () => api<AdminSession>("/auth/me"),
  roles: () => api<{ items: AdminRoleRow[] }>("/roles"),
  grantRole: (email: string, role: AdminRoleName) => api<AdminRoleRow>("/roles", { method: "POST", body: { email, role } }),
  changeRole: (id: number, role: AdminRoleName) => api<AdminRoleRow>(`/roles/${id}`, { method: "POST", body: { role } }),
  revokeRole: (id: number) => api<AdminRoleRow>(`/roles/${id}`, { method: "DELETE" }),
  audit: (params: Record<string, string>) => {
    const query = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "")).toString();
    return api<{ items: AuditRow[]; page: number; hasMore: boolean }>(`/audit${query ? `?${query}` : ""}`);
  },
  // admin.approvals-and-users (PAD-532)
  coachApprovals: () => api<{ items: PendingCoach[] }>("/coach-approvals"),
  approveCoach: (coachId: number) => api<CoachDecision>(`/coach-approvals/${coachId}/approve`, { method: "POST", body: {} }),
  rejectCoach: (coachId: number, reason?: string) =>
    api<CoachDecision>(`/coach-approvals/${coachId}/reject`, { method: "POST", body: reason ? { reason } : {} }),
  coachApprovalSetting: () => api<CoachApprovalSetting>("/settings/coach-approval"),
  setCoachApprovalSetting: (coachApprovalRequired: boolean) =>
    api<CoachApprovalSetting>("/settings/coach-approval", { method: "PUT", body: { coachApprovalRequired } }),
  users: (q: string, cursor?: string | null) => {
    const query = new URLSearchParams({ q, ...(cursor ? { cursor } : {}) }).toString();
    return api<{ items: UserRow[]; nextCursor: string | null }>(`/users?${query}`);
  },
  user: (userId: number) => api<UserDetail>(`/users/${userId}`),
  disableUser: (userId: number, reason: string) => api<unknown>(`/users/${userId}/disable`, { method: "POST", body: { reason } }),
  enableUser: (userId: number) => api<unknown>(`/users/${userId}/enable`, { method: "POST", body: {} }),
  resendVerification: (userId: number) => api<unknown>(`/users/${userId}/resend-verification`, { method: "POST", body: {} }),
  // admin.approvals-and-users rule 9: a read-only product session for that user, opened in a new tab.
  viewAs: (userId: number) => api<{ url: string; expiresAt: string; name: string }>(`/users/${userId}/view-as`, { method: "POST", body: {} }),
  // admin.work-dashboard (PAD-555): read-only; the server holds the Linear and GitHub tokens.
  work: (refresh = false) => api<WorkAnswer>(`/work${refresh ? "?refresh=1" : ""}`),
  // admin.engine-health (PAD-534): read-only.
  engineHealth: () => api<EngineHealth>("/engine-health"),
  engineHealthCoaches: (q: string) =>
    api<{ coaches: { coachId: number; name: string }[] }>(`/engine-health/coaches?q=${encodeURIComponent(q)}`),
  engineHealthCoach: (coachId: number) => api<CoachEngine>(`/engine-health/coaches/${coachId}`),
  // ── clubs and switches (PAD-533, admin.clubs-and-switches rules 1–3, 5, 6) ──
  clubs: (q: string, page = 1) =>
    api<{ items: ClubRow[]; page: number; hasMore: boolean }>(`/clubs?${new URLSearchParams({ q, page: String(page) }).toString()}`),
  club: (id: number) => api<ClubDetail>(`/clubs/${id}`),
  editClub: (id: number, body: Partial<Pick<ClubRow, "name" | "description" | "location">>) =>
    api<ClubDetail>(`/clubs/${id}`, { method: "PATCH", body }),
  addCourt: (clubId: number, name: string) => api<CourtRow>(`/clubs/${clubId}/courts`, { method: "POST", body: { name } }),
  renameCourt: (id: number, name: string) => api<CourtRow>(`/courts/${id}`, { method: "PATCH", body: { name } }),
  deleteCourt: (id: number) => api<{ deleted: boolean }>(`/courts/${id}`, { method: "DELETE" }),
  reorderCourts: (clubId: number, ids: number[]) => api<CourtRow[]>(`/clubs/${clubId}/courts/order`, { method: "PUT", body: { ids } }),
  linkCoach: (clubId: number, coachId: number) =>
    api<{ linked: boolean; changed: boolean }>(`/clubs/${clubId}/coaches`, { method: "POST", body: { coachId } }),
  unlinkCoach: (clubId: number, coachId: number) =>
    api<{ unlinked: boolean; warning?: "COACH_HAS_NO_CLUB" }>(`/clubs/${clubId}/coaches/${coachId}`, { method: "DELETE" }),
  capabilities: () => api<{ items: CapabilityRow[] }>("/settings/capabilities"),
  setCapability: (capability: string, off: boolean, reason: string | null) =>
    api<{ items: CapabilityRow[] }>(`/settings/capabilities/${capability}`, { method: "PUT", body: { off, reason } }),
  // ── moderation (PAD-631, admin.moderation rules 2–6) ──
  reports: (status: ReportStatus, page = 1) =>
    api<{ items: ReportRow[]; total: number; hasMore: boolean; page: number }>(
      `/reports?${new URLSearchParams({ status, page: String(page) }).toString()}`,
    ),
  reportsSummary: () => api<{ open: number }>("/reports/summary"),
  report: (id: number) => api<ReportDetail>(`/reports/${id}`),
  actOnReport: (id: number, action: ReportAction, note?: string) =>
    api<ReportRow>(`/reports/${id}/${action}`, { method: "POST", body: note ? { note } : {} }),
  deletionAudits: (entity: string, page = 1) =>
    api<{ items: DeletionAuditRow[]; total: number; hasMore: boolean; page: number }>(
      `/deletion-audits?${new URLSearchParams({ entity, page: String(page) }).toString()}`,
    ),
  // ── finance (PAD-742, admin.finance rules 1, 5, 5c, 8, 10): every console account ──
  financeSummary: (from?: string, to?: string) => {
    const query = new URLSearchParams(Object.entries({ from: from ?? "", to: to ?? "" }).filter(([, v]) => v !== "")).toString();
    return api<FinanceSummary>(`/finance/summary${query ? `?${query}` : ""}`);
  },
  financeCosts: (params: { category?: string; vendor?: string; includeDeleted?: boolean } = {}) => {
    const query = new URLSearchParams(
      Object.entries({
        category: params.category ?? "",
        vendor: params.vendor ?? "",
        includeDeleted: params.includeDeleted ? "true" : "",
      }).filter(([, v]) => v !== ""),
    ).toString();
    return api<{ items: FinanceCost[] }>(`/finance/costs${query ? `?${query}` : ""}`);
  },
  createFinanceCost: (body: FinanceCostInput) => api<FinanceCost>("/finance/costs", { method: "POST", body }),
  updateFinanceCost: (id: number, body: Partial<FinanceCostInput>) =>
    api<FinanceCost>(`/finance/costs/${id}`, { method: "PUT", body }),
  deleteFinanceCost: (id: number) => api<FinanceCost>(`/finance/costs/${id}`, { method: "DELETE" }),
  previewFinanceImport: (text: string) =>
    api<FinanceImportPreview>("/finance/costs/import", { method: "POST", body: { text, dryRun: true } }),
  importFinanceCosts: (text: string) =>
    api<{ dryRun: false; created: number[] }>("/finance/costs/import", { method: "POST", body: { text, dryRun: false } }),
  financeCostRevisions: (id: number) => api<{ items: FinanceCostRevision[] }>(`/finance/costs/${id}/revisions`),
  financeGcpMonth: (month: string) =>
    api<{ month: string; items: FinanceGcpLine[] }>(`/finance/gcp?month=${encodeURIComponent(month)}`),
  financeImportRuns: () => api<{ items: FinanceImportRun[] }>("/finance/import-runs"),
  financeImportNow: () => api<FinanceImportRun>("/finance/gcp/import", { method: "POST", body: {} }),
};

// ── finance (PAD-742) ──
export const FINANCE_CATEGORIES = ["infrastructure", "ai_tools", "stores", "domains_dns", "email_crm", "other"] as const;
export type FinanceCategory = (typeof FINANCE_CATEGORIES)[number];
export const FINANCE_RECURRENCES = ["once", "monthly", "annual"] as const;
export type FinanceRecurrence = (typeof FINANCE_RECURRENCES)[number];

export interface FinanceImportStatus {
  configured: boolean;
  lastRun: { outcome: string; startedAt: string; finishedAt: string | null; errorCode: string | null } | null;
  lastOkAt: string | null;
  stale: boolean;
}

export interface FinanceSummaryMonth {
  month: string;
  byCategory: Partial<Record<FinanceCategory, string>>;
  total: string;
  cumulative: string;
}

export interface FinanceSummary {
  categories: FinanceCategory[];
  start: string | null;
  months: FinanceSummaryMonth[];
  superseded: { costId: number; month: string }[];
  importStatus: FinanceImportStatus;
}

export interface FinanceCostInput {
  category: FinanceCategory;
  vendor: string;
  description: string;
  currency: string;
  amount: string;
  amountEur?: string | null;
  recurrence: FinanceRecurrence;
  startsOn: string;
  endsOn?: string | null;
  gcpInvoice?: boolean;
  notes?: string | null;
}

export interface FinanceCost extends Required<Omit<FinanceCostInput, "amountEur" | "endsOn" | "notes">> {
  id: number;
  amountEur: string;
  endsOn: string | null;
  notes: string | null;
  createdByEmail: string;
  updatedByEmail: string;
  deletedAt: string | null;
  deletedByEmail: string | null;
  createdAt: string;
  updatedAt: string;
}

/** admin.finance rule 5c: one line of a dry run, with its cost or the error the form would show. */
export type FinanceImportLine =
  | { line: number; ok: true; cost: FinanceCostInput & { amountEur: string } }
  | { line: number; ok: false; error: string; field: string | null };

export interface FinanceImportPreview {
  dryRun: true;
  lines: FinanceImportLine[];
  invalid: number;
}

export interface FinanceCostRevision {
  id: number;
  costId: number;
  revision: number;
  action: "create" | "update" | "delete";
  snapshot: FinanceCost;
  actorEmail: string;
  createdAt: string;
}

export interface FinanceGcpLine {
  projectId: string;
  service: string;
  currency: string;
  cost: string;
  credits: string;
  net: string;
}

export interface FinanceImportRun {
  id: number;
  trigger: "schedule" | "manual";
  actorEmail: string | null;
  startedAt: string;
  finishedAt: string | null;
  outcome: "running" | "ok" | "error" | "not_configured";
  months: string[];
  rows: number;
  errorCode: string | null;
  errorMessage: string | null;
}

/** admin.finance rule 10: the CSV needs the bearer token, so it is fetched and saved as a Blob. */
export async function downloadFinanceCsv(from?: string, to?: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  const query = new URLSearchParams(Object.entries({ from: from ?? "", to: to ?? "" }).filter(([, v]) => v !== "")).toString();
  const token = getToken();
  const response = await fetchImpl(`/admin/api/finance/export.csv${query ? `?${query}` : ""}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) throw new ApiError(response.status, `HTTP_${response.status}`);
  const blob = await response.blob();
  const match = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "");
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = match?.[1] ?? "levapp-custos.csv";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export type ReportStatus = "open" | "closed";
export type ReportAction = "dismiss" | "delete-message" | "disable-author";
export type ReportOutcome = "dismissed" | "message_deleted" | "author_disabled";

export interface ReportPerson {
  id: number;
  name: string;
  username: string;
}

export interface ReportRow {
  id: number;
  createdAt: string;
  status: ReportStatus;
  outcome: ReportOutcome | null;
  reason: string | null;
  closedAt: string | null;
  closedBy: string | null;
  reporter: ReportPerson;
  message: { id: number; text: string; deleted: boolean };
  author: ReportPerson | null;
  conversationId: number;
}

export interface ReportDetail extends ReportRow {
  context: { id: number; text: string; deleted: boolean; senderId: number | null; senderName: string | null; sentAt: string; reported: boolean }[];
  participants: ReportPerson[];
}

export interface DeletionAuditRow {
  id: number;
  createdAt: string;
  actor: ReportPerson | null;
  entity: string;
  entityId: number | string | null;
  action: string;
  label: string | null;
  details: Record<string, unknown> | null;
}

export interface PendingCoach {
  coachId: number;
  userId: number;
  name: string;
  username: string;
  email: string | null;
  emailVerified: boolean;
  requestedAt: string | null;
}

export interface CoachDecision {
  coachId: number;
  approvalStatus: string;
}

export interface CoachApprovalSetting {
  coachApprovalRequired: boolean;
  source: "database" | "environment";
}

export type UserStatus = "inactive" | "active" | "disabled";

export interface UserRow {
  userId: number;
  name: string;
  username: string;
  email: string | null;
  emailVerified: boolean;
  status: UserStatus;
  roles: ("coach" | "player")[];
  createdAt: string;
}

export interface UserDetail extends UserRow {
  language: string | null;
  pushRegistered: boolean;
  isSuperadmin: boolean;
  adminRole: AdminRoleRow | null;
  coach?: { coachId: number; approvalStatus: string; rejectionReason: string | null; clubs: { clubId: number; name: string }[] };
  player?: { playerId: number; coaches: { coachId: number; name: string }[] };
  audit: AuditRow[];
}

export type DeployIdentity = { gitSha: string; alembicHead: string | null };
/** Rules 8a and 13: a population split by push channel. */
export type PushReach = { total: number; noChannel: number; webPushOnly: number; nativeOnly: number; nativeAndWebPush: number };

export type IncidentKind = "email_failed" | "push_failed" | "reminder_skipped_past_due" | "push_registration_failed"
  // PAD-689: one row per minute in which live-update streams were refused or pushes dropped.
  | "stream_refused" | "push_dropped";
export type PushReceiptStatus = "pending" | "ok" | "error" | "expired";
export type PushReceiptCounts = Record<PushReceiptStatus, number> & { errorsByCode: Record<string, number> };

export interface EngineHealth {
  computedAt: string;
  vacancies: {
    open: number;
    byRoundAndBatch: { round: number; batch: number; count: number }[];
    pendingApproval: number;
    oldestOpenAgeSeconds: number | null;
  };
  invitations: { live: number; byRound: { round: number | null; count: number }[] };
  scheduler:
    | { available: false }
    | { available: true; total: number; byFamily: Record<string, number>; overdue: number; singletons: Record<string, boolean> };
  incidents: {
    last24h: Record<IncidentKind, number>;
    last7d: Record<IncidentKind, number>;
    recent: { id: number; createdAt: string; kind: IncidentKind; channel: string; userId: number | null; subjectType: string | null; subjectId: number | null; errorClass: string | null; detail: string | null }[];
  };
  /** PAD-745: absent from a backend older than the receipts. */
  pushReceipts?: { last24h: PushReceiptCounts; last7d: PushReceiptCounts };
  accounts: { users: Record<string, number>; coaches: Record<string, number>; players: number; createdLast7d: number };
  /** Rule 8 (PAD-746): absent from an API that predates it. */
  push?: {
    activeStudents7d: PushReach;
    /** Rule 13 (PAD-789): students someone wrote to in the last `windowDays` days; absent from an older API. */
    messageRecipients?: PushReach & { windowDays: number };
    /** Rule 8e (PAD-789 item 3): students whose notification refusal is still unanswered by a channel; absent from an older API. */
    permissionRefused?: { windowDays: number; total: number; ios: number; android: number; web: number };
    registrationFailures7d: Record<"ios" | "android" | "web", number>;
  };
  deploy: { this: DeployIdentity; other: DeployIdentity | string };
  /** Rule 10 (PAD-913): the new engine's counts; absent while no coach is on `new`. */
  engine?: EngineHealthEngine;
}

/** Rule 10's wire shape, mirrored from `EngineHealthBlock` in @levelup/types: the console builds
 * alone (admin.foundation rule 14) and takes no product package. `side` null is either side;
 * `levelId`/`levelLabel` null is any level. Tier 0 is the coach's list, 1 the students' waiting
 * list, n ≥ 2 group n − 1. */
export interface EngineHealthEngine {
  coaches: { old: number; new: number };
  sessions: { upcoming: number; next7Days: number };
  openSpots: {
    byType: { side: "left" | "right" | null; levelId: number | null; levelLabel: string | null; open: number }[];
    uncovered: number;
  };
  invitations: {
    counting: number;
    openNotCounting: number;
    byTier: { tier: number; counting: number; openNotCounting: number }[];
    sentLast24h: number;
  };
  approvals: { pending: number; dismissed: number };
  alerts: { byReason: { reason: string; count: number }[] };
  outbox: { pending: number; stuckOver5Min: number };
  tick: { present: boolean; overdue: boolean; sessionFailures24h: number };
  /** Rule 10 (PAD-944 review): the classes the adoption run keeps failing on, a red item when any; absent from an older API. */
  unadopted?: { count: number; classes: Array<{ lessonInstanceId: number; coachId: number; start: string }> };
}

export interface CoachEngine {
  coachId: number;
  name: string;
  settings: Record<string, unknown> & { autoNotifyEnabled: boolean; invitationMode: string };
  openVacancies: number;
  liveInvitations: number;
  scheduledJobs: { id: string; nextRunTime: string | null }[];
}

export interface ClubRow {
  id: number;
  name: string;
  description: string | null;
  location: string | null;
  coaches: number;
  players: number;
  courts: number;
  lessons: number;
}

export interface CourtRow {
  id: number;
  name: string;
  position: number;
}

export interface ClubDetail extends ClubRow {
  courtsList: CourtRow[];
  coachesList: { coachId: number; name: string | null; email: string | null; linkedAt: string | null }[];
}

export interface CapabilityRow {
  capability: string;
  kind: "feature" | "compat";
  off: boolean;
  reason: string | null;
  changedAt: string | null;
  changedBy: string | null;
}

export interface AdminRoleRow {
  id: number;
  email: string;
  role: AdminRoleName;
  userId: number | null;
  grantedByEmail: string | null;
  grantedAt: string;
  revokedAt: string | null;
  active: boolean;
}

export interface AuditRow {
  id: number;
  createdAt: string;
  actorEmail: string;
  actorRole: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  before: unknown;
  after: unknown;
  requestId: string;
  outcome: "ok" | "denied" | "error";
}
