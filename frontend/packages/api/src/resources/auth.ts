import { getApi } from "../client";

export type MeResponse = {
  birthDate?: string | null;
  country?: string | null;
  /** PAD-637 (auth.legal-catch-up rule 1): what the next-login screen asks for. Absent from a server
   * that predates it, which a client treats as nothing pending. */
  legalPending?: { terms: boolean; birthDate: boolean };
  id: number;
  username: string;
  name: string;
  roles: string[];
  coachId: string | null;
  /**
   * PAD-225: a student's coaches (`coach_in_player`), `[]` for a coach. This —
   * not an empty calendar — is what "not connected to a coach yet" means.
   */
  coaches?: MeCoach[];
  isSuperAdmin: boolean;
  language?: "pt" | "en";
  /** PAD-81: profile fields the Settings profile form is hydrated from. */
  abbreviation?: string;
  email?: string | null;
  phone?: string | null;
  /**
   * PAD-112: the student's standing block preferences for class-slot
   * solicitations. Three INDEPENDENT levels — `blockAllNotifications` is a
   * superset in effect, but it does not imply or clear the other two.
   */
  blockAutoInvitations?: boolean;
  blockManualInvitations?: boolean;
  blockAllNotifications?: boolean;
  /** Free text the student writes; deliberately visible to their coach. */
  notificationBlockReason?: string;
  /** PAD-232: request alerts opt-out (notifications.request-alerts rule 6). */
  requestAlerts?: boolean;
  /** PAD-680: the notification sound (notifications.notification-sound rule 1). */
  notificationSound?: boolean;
  /**
   * auth.coach-approval: a self-registered coach is `pending` until a LevApp
   * admin approves them; `null` for students. Existing coaches were backfilled
   * to `approved`, so an absent value is treated as approved by callers.
   */
  coachApproval?: CoachApprovalStatus | null;
  /** auth.register rule 9: the coach's clubs (empty for a student). */
  clubs?: ClubSummary[];
  /** clubs.join-request rule 6: the most recent pending request, or null. */
  pendingClubJoinRequest?: PendingClubJoinRequest | null;
  /**
   * auth.email-verification rule 2: `pending` means the person must type the
   * 6-digit code before anything else opens (self-signup, or a new email
   * saved in Settings). `unverified` is an email nobody asked them to verify
   * (coach-typed) — never held. Absent on an older backend: treated as
   * verified.
   */
  emailVerification?: EmailVerificationState;
  /** Seconds until "Send a new code" is allowed again; 0 when it is. */
  emailVerificationResendInSeconds?: number;
  /**
   * PAD-839 (dashboard.student-setup-guide rule 14): the setup guide's choices, kept on the
   * account. Absent from an older backend, which a client treats as nothing chosen.
   */
  setupGuide?: SetupGuideState;
};

/**
 * PAD-225 / PAD-839: one of a student's coaches. `level` (the coach's level label) and `side` are
 * what that coach set for this student (settings.profile rule 12); null when not set, absent on an
 * older backend.
 */
export type MeCoach = {
  id: number;
  name: string;
  level?: string | null;
  side?: "left" | "right" | "both" | null;
};

/** PAD-839: the setup guide's per-account state (dashboard.student-setup-guide rule 14). */
export type SetupGuideState = {
  /** UTC ISO instant of the last close of the first-login sheet, or null. Compared as Lisbon dates. */
  snoozedAt: string | null;
  hidden: boolean;
  readyClosed: boolean;
  alwaysAvailable: boolean;
  alertsConfirmed: boolean;
};

export type EmailVerificationState = "verified" | "pending" | "unverified";

export type CoachApprovalStatus = "pending" | "approved" | "rejected";

export type ClubSummary = { id: number; name: string };

export type PendingClubJoinRequest = {
  id: number;
  clubId: number;
  clubName: string;
};

/** auth.register rule 1 (+ rules 16–17): the self-service signup body. */
export type RegisterPayload = {
  role: "coach" | "student";
  name: string;
  username: string;
  email: string;
  password: string;
  /** YYYY-MM-DD, required. */
  birthDate: string;
  /** ISO 3166-1 alpha-2, required. */
  country: string;
  /** auth.register rule 19 (PAD-485): the required Terms checkbox; sent by a client declaring
   *  `terms-acceptance`, which the server then requires to be `true`. */
  termsAccepted?: boolean;
};

/** auth.register rule 18: LevApp accepts adults only, so signup always signs in. */
export type RegisterResponse = {
  accessToken: string;
  user: {
    id: number;
    name: string;
    role: "coach" | "player";
    emailVerification?: EmailVerificationState;
  };
};

/**
 * auth.register: create your own account. 201 on success; 400 (validation) or
 * 409 (username/email taken) come back as `{error, field?}` on the axios
 * error's `response.data`.
 */
export async function register(payload: RegisterPayload): Promise<RegisterResponse> {
  const res = await getApi().post("/auth/register", payload);
  return res.data;
}

/**
 * PAD-81: partial update of the signed-in user's own profile. Only the keys
 * present are changed server-side, so callers can save a single field.
 */
export type UpdateMePayload = {
  language?: "pt" | "en";
  name?: string;
  abbreviation?: string;
  email?: string;
  phone?: string;
  /** PAD-630: ISO 3166-1 alpha-2; the server upper-cases it and answers 400 for anything else. */
  country?: string;
  /** PAD-640 (settings.profile rule 10): YYYY-MM-DD; under 18 is 400 UNDERAGE, never cleared. */
  birthDate?: string;
  /** PAD-112 — see MeResponse. Sending `false` clears the flag. */
  blockAutoInvitations?: boolean;
  blockManualInvitations?: boolean;
  blockAllNotifications?: boolean;
  notificationBlockReason?: string;
  /** PAD-232: request alerts opt-out (notifications.request-alerts rule 6). */
  requestAlerts?: boolean;
  /** PAD-680: the notification sound (notifications.notification-sound rule 1). */
  notificationSound?: boolean;
  /**
   * PAD-839 (dashboard.student-setup-guide rule 14): student-only. The server stamps its own time;
   * `false` is refused for the three that only switch on.
   */
  setupGuideSnooze?: true;
  setupGuideHidden?: boolean;
  setupGuideReadyClosed?: true;
  setupGuideAlertsConfirmed?: true;
  alwaysAvailable?: boolean;
};

export async function getMe(): Promise<MeResponse> {
  const res = await getApi().get("/auth/me");
  return res.data;
}

/** PAD-637 (auth.legal-catch-up rule 3): accept the Terms and/or give the birth date that is pending.
 * Each pending part is required; answers the new `me`. */
export async function acceptLegal(payload: { termsAccepted?: boolean; birthDate?: string }): Promise<MeResponse> {
  const res = await getApi().post("/auth/me/legal", payload);
  return res.data;
}

export async function updateMe(payload: UpdateMePayload): Promise<MeResponse> {
  const res = await getApi().patch("/auth/me", payload);
  return res.data;
}

/** Soft-deletes the signed-in account and invalidates all sessions server-side (App Store 5.1.1(v)). */
export async function deleteAccount(): Promise<void> {
  await getApi().delete("/auth/me");
}

// ── auth.email-verification ────────────────────────────────────────────────

export type SendVerificationCodeResponse = {
  email: string;
  expiresInSeconds: number;
  resendAvailableInSeconds: number;
};

/**
 * Rule 4: mail a fresh 6-digit code to the signed-in user's own email.
 * Errors come back as `{error, retryAfterSeconds?}` on `response.data`:
 * 429 RESEND_TOO_SOON, 409 ALREADY_VERIFIED, 400 NO_EMAIL, 503 MAIL_FAILED.
 */
export async function sendEmailVerificationCode(): Promise<SendVerificationCodeResponse> {
  const res = await getApi().post("/auth/email-verification/send");
  return res.data;
}

/**
 * Rule 5: check the code. 200 answers with the `/auth/me` payload so the
 * caller can route on it; 400 `{error: "INVALID_CODE", attemptsLeft}`;
 * 410 `{error: "CODE_EXPIRED"}` — offer "Send a new code".
 */
export async function confirmEmailVerificationCode(code: string): Promise<MeResponse> {
  const res = await getApi().post("/auth/email-verification/confirm", { code });
  return res.data;
}

// ── auth.password-recovery (PAD-139) ────────────────────────────────────────

export type PasswordRecoveryRequestResponse = {
  ok: true;
  expiresInSeconds: number;
  resendAvailableInSeconds: number;
};

export type PasswordRecoveryConfirmPayload = {
  email: string;
  code: string;
  newPassword: string;
};

export type PasswordRecoveryConfirmResponse = {
  accessToken: string;
  user: { id: number; name: string; role: "coach" | "player" };
};

/**
 * Rule 2: mail the username and a 6-digit code to the account with this
 * email. Always 200 with the same body, whether or not the email has an
 * account; the only error is 400 `INVALID_EMAIL`. No session needed.
 */
export async function requestPasswordRecovery(email: string): Promise<PasswordRecoveryRequestResponse> {
  const res = await getApi().post("/auth/password-recovery/request", { email });
  return res.data;
}

/**
 * Rule 6: code + new password. 200 answers with the login body (token +
 * user); 400 `{error: "INVALID_CODE", attemptsLeft}` or `WEAK_PASSWORD`;
 * 410 `{error: "CODE_EXPIRED"}` — offer "Send a new code".
 */
export async function confirmPasswordRecovery(
  payload: PasswordRecoveryConfirmPayload,
): Promise<PasswordRecoveryConfirmResponse> {
  const res = await getApi().post("/auth/password-recovery/confirm", payload);
  return res.data;
}

// ── auth.coach-approval rule 12 (PAD-233) ───────────────────────────────────

/**
 * A rejected coach asks for approval again, from the login screen, with the
 * credentials they just typed. 200 answers with the login body (the client
 * signs them in and lands on the pending screen); 401 wrong credentials;
 * 410 not a rejected coach. The login itself answers 403
 * `{error: "COACH_REJECTED", reason}` for a rejected coach (rule 11).
 */
export async function reapplyCoachApproval(payload: { username: string; password: string }): Promise<{
  accessToken: string;
  user: { id: number; name: string; role: "coach" | "player" };
}> {
  const res = await getApi().post("/auth/coach-approval/reapply", payload);
  return res.data;
}

// ── auth.social-sign-in (PAD-618) ───────────────────────────────────────────

export type SocialLoginResponse = {
  accessToken: string;
  user: { id: number; name: string; role: "coach" | "player"; emailVerification?: EmailVerificationState };
};

/** Rule 2c: no account yet — complete sign-up with the ticket. Nothing is written until then. */
export type SocialNeedsProfileResponse = {
  needsProfile: true;
  signupTicket: string;
  name: string;
  email: string;
};

export type SocialSignInResponse = SocialLoginResponse | SocialNeedsProfileResponse;

export type SocialSignInPayload = {
  provider: "google" | "apple";
  idToken: string;
  /** Apple only: the raw nonce whose SHA-256 the token carries. */
  nonce?: string;
  /** Apple only: the name Apple gave the app on the first authorization (its token has none). */
  name?: string;
};

export type CompleteSocialSignUpPayload = {
  signupTicket: string;
  role: "coach" | "student";
  /** YYYY-MM-DD. */
  birthDate: string;
  /** ISO 3166-1 alpha-2. */
  country: string;
  termsAccepted: true;
};

/**
 * Rule 1: exchange a provider ID token for a session. Answers the login body, or
 * `needsProfile`. 401 `INVALID_PROVIDER_TOKEN`, 503 `PROVIDER_NOT_CONFIGURED`, and the
 * login refusals (403 COACH_REJECTED, 401 ACCOUNT_DISABLED) come back on `response.data`.
 */
export async function socialSignIn(payload: SocialSignInPayload): Promise<SocialSignInResponse> {
  const res = await getApi().post("/auth/social", payload);
  return res.data;
}

/**
 * Rule 4: finish a new account. 200 answers with the login body; 400 `{error, field, code?}`
 * (field role|birthDate|country|terms), 401 `INVALID_SIGNUP_TICKET`, 409 `ALREADY_COMPLETED` / email.
 */
export async function completeSocialSignUp(payload: CompleteSocialSignUpPayload): Promise<SocialLoginResponse> {
  const res = await getApi().post("/auth/social/complete", payload);
  return res.data;
}
