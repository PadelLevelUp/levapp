import re

from datetime import datetime, timedelta, timezone

from flask import Blueprint, abort, current_app, request, jsonify
from flask_jwt_extended import create_access_token, jwt_required, get_jwt_identity, get_jwt
from werkzeug.security import check_password_hash

from padel_app.models import PushSubscription, TokenBlocklist, User
from padel_app.sql_db import db
from padel_app.services.account_service import delete_account_service
from padel_app.services.user_service import (
    OWN_PROFILE_FIELDS,
    ProfileValidationError,
    update_own_profile_service,
)
from padel_app.services.registration_service import (
    RegistrationError,
    accept_legal_catch_up,
    legal_pending,
    register_user_service,
)
from padel_app.services.club_service import latest_pending_club_join_request
from padel_app.services.coach_approval_service import (
    reapply_coach_service,
    rejected_coach_of,
)
from padel_app.services.email_verification_service import (
    EmailVerificationError,
    confirm_code,
    resend_available_in,
    send_code,
    verification_state,
)
from padel_app.services.password_recovery_service import (
    PasswordRecoveryError,
    confirm_recovery,
    request_recovery,
)
from padel_app.utils.dates import to_utc_iso, utcnow_naive
from padel_app.utils.debug_flags import debug_endpoints_enabled
from padel_app.utils.rate_limit import rate_limited
from padel_app.utils.tokens import issue_access_token

bp = Blueprint("auth_api", __name__, url_prefix="/api/auth")


def _student_coaches(user):
    """`[{id, name}]` of the coaches a student is on the roster of; `[]` for a coach."""
    player = getattr(user, "player", None)
    if user.coach or player is None:
        return []
    rels = [rel for rel in player.coaches_relations if rel.coach is not None]
    # PAD-839 (settings.profile rule 12): each coach's level label and side for this student,
    # shown by the setup guide's step 5. Additive keys; old builds ignore them.
    return [
        {
            "id": rel.coach.id,
            "name": rel.coach.name,
            "level": rel.level.label if rel.level is not None else None,
            "side": rel.side,
        }
        for rel in sorted(rels, key=lambda r: (r.coach.name or "").lower())
    ]


def _serialize_me(user):
    """The payload the app hydrates its session and Settings profile form from."""
    coach = user.coach
    pending = latest_pending_club_join_request(coach)
    return {
        # auth.register rule 9 / auth.coach-approval: the client routes a coach
        # by `coachApproval` first (pending / rejected screens), then by
        # `clubs` (club onboarding vs dashboard). `pendingClubJoinRequest` is
        # the most recent pending request (clubs.join-request rule 6).
        "coachApproval": coach.approval_status if coach else None,
        "clubs": [{"id": c.id, "name": c.name} for c in coach.clubs] if coach else [],
        # auth.register rule 9 / players.join-token rule 8: a student's coaches,
        # so "not connected to a coach yet" is read from here and never
        # inferred from an empty calendar (TestFlight feedback 2026-09-07).
        "coaches": _student_coaches(user),
        "pendingClubJoinRequest": (
            {"id": pending.id, "clubId": pending.club_id, "clubName": pending.club.name}
            if pending else None
        ),
        "id": user.id,
        "username": user.username,
        "name": user.name,
        "roles": ["coach"] if user.coach else ["player"],
        "coachId": user.coach.id if user.coach else None,
        "isSuperAdmin": user.is_superadmin,
        "language": getattr(user, "language", "pt") or "pt",
        # PAD-81: the Settings profile form is hydrated from here instead of
        # from hardcoded local defaults.
        "abbreviation": user.abbreviation_display,
        "email": user.email,
        "phone": user.phone,
        # auth.email-verification rule 2: "verified" | "pending" | "unverified".
        # Clients hold a `pending` user on the code screen; nothing else.
        "emailVerification": verification_state(user),
        "emailVerificationResendInSeconds": resend_available_in(user),
        # PAD-112: the student's standing class-invitation block preferences.
        # Per-user, so they ride on this route rather than on a coach-scoped one
        # (settings.role-scope rule 8 keeps /auth/me open to both roles).
        "blockAutoInvitations": bool(user.notif_block_auto_invitations),
        "blockManualInvitations": bool(user.notif_block_manual_invitations),
        "blockAllNotifications": bool(user.notif_block_all),
        "notificationBlockReason": user.notif_block_reason or "",
        # PAD-232: request alerts opt-out (notifications.request-alerts rule 6).
        "requestAlerts": user.notif_request_alerts is not False,
        # PAD-680: the notification sound (notifications.notification-sound rule 1).
        "notificationSound": user.notif_sound is not False,
        "birthDate": user.birth_date.isoformat() if user.birth_date else None,
        "country": user.country,
        # PAD-637 (auth.legal-catch-up rule 1): what the next-login screen asks for.
        "legalPending": legal_pending(user),
        # PAD-839 (dashboard.student-setup-guide rule 14): the setup guide's choices, per account.
        "setupGuide": {
            "snoozedAt": to_utc_iso(user.setup_guide_snoozed_at),
            "hidden": user.setup_guide_hidden_at is not None,
            "readyClosed": user.setup_guide_ready_closed_at is not None,
            "alwaysAvailable": user.setup_always_available_at is not None,
            "alertsConfirmed": user.setup_alerts_confirmed_at is not None,
        },
    }

@bp.post("/register")
@rate_limited("register")
def register():
    """auth.register — self-service signup for coaches and students."""
    data = request.get_json(silent=True) or {}
    # B-130: ONE instant for the whole request, passed through to the service.
    now = utcnow_naive()
    try:
        user = register_user_service(data, now=now)
    except RegistrationError as exc:
        db.session.rollback()
        payload = {"error": exc.message}
        if exc.field:
            payload["field"] = exc.field
        if getattr(exc, "code", None):
            payload["code"] = exc.code
        return jsonify(payload), exc.status

    access_token = issue_access_token(user.id)
    return jsonify({
        "accessToken": access_token,
        "user": {
            "id": user.id,
            "name": user.name,
            "role": user.role,
            "emailVerification": verification_state(user),
        },
    }), 201


# ── auth.email-verification ────────────────────────────────────────────────

@bp.post("/email-verification/send")
@rate_limited("verification")
@jwt_required()
def email_verification_send():
    """Rule 4: mail a fresh 6-digit code to the caller's own email."""
    user = User.query.get_or_404(int(get_jwt_identity()))
    try:
        body = send_code(user)
    except EmailVerificationError as exc:
        db.session.rollback()
        return jsonify(exc.payload()), exc.status
    return jsonify(body), 200


@bp.post("/email-verification/confirm")
@rate_limited("verification")
@jwt_required()
def email_verification_confirm():
    """Rule 5: check the code; on success answer with the /me payload."""
    user = User.query.get_or_404(int(get_jwt_identity()))
    data = request.get_json(silent=True) or {}
    try:
        confirm_code(user, data.get("code"))
    except EmailVerificationError as exc:
        return jsonify(exc.payload()), exc.status
    return jsonify(_serialize_me(user)), 200


@bp.get("/email-verification/debug/last-code")
@jwt_required(optional=True)
def email_verification_debug_last_code():
    """Rule 11 — E2E only. 404 unless E2E_DEBUG_ENDPOINTS is on. Returns the
    code from the newest captured mail addressed to the caller's own email,
    or to `?email=` — the Maestro runner holds no token, and the outbox only
    exists on the flag-gated test backend, so there is nothing to protect."""
    if not debug_endpoints_enabled():
        abort(404)
    from padel_app.tools.email_tools import last_captured_for

    email = (request.args.get("email") or "").strip()
    if not email:
        identity = get_jwt_identity()
        if identity is None:
            return jsonify({"error": "NO_EMAIL"}), 401
        email = User.query.get_or_404(int(identity)).email
    msg = last_captured_for(email)
    if msg is None:
        return jsonify({"error": "NO_MAIL"}), 404
    match = re.search(r"\b(\d{6})\b", msg.get("body") or "")
    if not match:
        return jsonify({"error": "NO_CODE"}), 404
    return jsonify({"code": match.group(1), "subject": msg["subject"]}), 200


# ── auth.password-recovery ─────────────────────────────────────────────────

@bp.post("/password-recovery/request")
@rate_limited("recovery")
def password_recovery_request():
    """Rule 2: always the same 200, whether or not the email has an account."""
    data = request.get_json(silent=True) or {}
    try:
        body = request_recovery(data.get("email"))
    except PasswordRecoveryError as exc:
        db.session.rollback()
        return jsonify(exc.payload()), exc.status
    return jsonify(body), 200


@bp.post("/password-recovery/confirm")
@rate_limited("recovery")
def password_recovery_confirm():
    """Rule 6: code + new password; answers with the login body."""
    data = request.get_json(silent=True) or {}
    try:
        body = confirm_recovery(data.get("email"), data.get("code"), data.get("newPassword"))
    except PasswordRecoveryError as exc:
        return jsonify(exc.payload()), exc.status
    return jsonify(body), 200


def _signed_in_answer(user):
    """What a successful sign-in answers (auth.login rules 10–12), shared with
    auth.social-sign-in rule 3: the same refusals and the same token for the same account."""
    # auth.coach-approval rule 11 (PAD-233): right credentials, rejected
    # coach — say why, issue nothing. Wrong credentials stay 401 above so the
    # status never leaks to a guesser.
    rejected = rejected_coach_of(user)
    if rejected is not None:
        return {"error": "COACH_REJECTED", "reason": rejected.rejection_reason}, 403

    # auth.login rule 12 (B-053): any other disabled account — deleted, or
    # deactivated — is refused with a clear code and no token.
    if user.status == "disabled":
        return {"error": "ACCOUNT_DISABLED"}, 401

    access_token = issue_access_token(user.id)

    return {
        "accessToken": access_token,
        "user": {
            "id": user.id,
            "name": user.name,
            "role": user.role,
        }
    }


@bp.post("/login")
@rate_limited("login")
def login():
    data = request.get_json() or {}

    username = data.get("username")
    password = data.get("password")
    

    if not username or not password:
        return {"error": "Email and password required"}, 400

    # auth.login rule 2a (PAD-799): the exact spelling, else the one account matching ignoring case.
    from padel_app.tools.username_tools import find_user_by_username

    user = find_user_by_username(username)

    # auth.login rule 11 (PAD-269): a coach-created account with no password yet
    # is a wrong password, not a 500 that tells a caller the username exists.
    if not user or not user.password or not check_password_hash(user.password, password):
        return {"error": "Invalid credentials"}, 401

    return _signed_in_answer(user)


@bp.post("/coach-approval/reapply")
def coach_approval_reapply():
    """auth.coach-approval rule 12 (PAD-233): a rejected coach asks again."""
    data = request.get_json(silent=True) or {}
    body = reapply_coach_service(data.get("username"), data.get("password"))
    return jsonify(body), 200


@bp.post("/logout")
@jwt_required()
def logout():
    jti = get_jwt()["jti"]
    # auth.logout rule 4 (PAD-418, B-167): the app may send its push token so the
    # caller's own (user, token) row goes in this same authenticated request —
    # an unregister DELETE sent separately can lose the race with the revocation
    # below and leave the phone on this account's pushes. Optional: App Store
    # 1.0/1.1.0 send no body and see no change. Only the caller's row is touched
    # (messaging.push-notifications rule 9). A token that is not an Expo token (iOS builds 34 and
    # 35 send the raw device token, B-706) removes every Expo row the caller holds (rule 9b).
    body = request.get_json(silent=True)
    body = body if isinstance(body, dict) else {}
    push_token = body.get("pushToken")
    if isinstance(push_token, str) and push_token:
        from padel_app.utils.push_token_shape import revoke_device_token

        revoke_device_token(int(get_jwt_identity()), push_token)
    # Rule 4 (PAD-753): the web names its browser; only the caller's row for it goes.
    push_endpoint = body.get("pushEndpoint")
    if isinstance(push_endpoint, str) and push_endpoint:
        PushSubscription.query.filter_by(user_id=int(get_jwt_identity()), endpoint=push_endpoint).delete(
            synchronize_session=False
        )
    db.session.add(TokenBlocklist(jti=jti))
    # auth.logout rule 3 (PAD-269): rows older than the token lifetime (plus a
    # day) belong to expired tokens and only slow the per-request lookup.
    lifetime = current_app.config.get("JWT_ACCESS_TOKEN_EXPIRES")
    if not isinstance(lifetime, timedelta):
        lifetime = timedelta(days=30)
    cutoff = datetime.now(timezone.utc).replace(tzinfo=None) - lifetime - timedelta(days=1)
    TokenBlocklist.query.filter(TokenBlocklist.created_at < cutoff).delete(synchronize_session=False)
    db.session.commit()
    return {"message": "Successfully logged out"}, 200

@bp.get("/me")
@jwt_required()
def me():
    user_id = int(get_jwt_identity())
    user = User.query.get_or_404(user_id)

    return jsonify(_serialize_me(user))


@bp.post("/me/legal")
@jwt_required()
def accept_legal():
    """auth.legal-catch-up rule 3 (PAD-637): an older account accepts the Terms and/or gives its birth
    date. Answers the new `me`; any refusal is the sign-up shape and writes nothing."""
    user = User.query.get_or_404(int(get_jwt_identity()))
    try:
        accept_legal_catch_up(user, request.get_json() or {}, utcnow_naive())
    except RegistrationError as exc:
        db.session.rollback()
        payload = {"error": exc.message, "field": exc.field}
        if getattr(exc, "code", None):
            payload["code"] = exc.code
        return jsonify(payload), exc.status
    db.session.commit()
    return jsonify(_serialize_me(user))


@bp.delete("/me")
@jwt_required()
def delete_me():
    user_id = int(get_jwt_identity())
    delete_account_service(user_id)
    return jsonify({"message": "Account deleted"}), 200


@bp.patch("/me")
@jwt_required()
def update_me():
    user_id = int(get_jwt_identity())
    data = request.get_json() or {}
    # PAD-81: only the fields a user may change on their own account, and only
    # the ones actually present in the payload (partial update).
    payload = {k: v for k, v in data.items() if k in OWN_PROFILE_FIELDS}

    try:
        # PAD-839: one instant for the request (the setup guide's snooze stores it).
        user = update_own_profile_service(user_id, payload, now=utcnow_naive())
    except ProfileValidationError as exc:
        db.session.rollback()
        body = {"error": exc.message}
        # PAD-640: a coded refusal (UNDERAGE, INVALID_BIRTH_DATE) names its code and field.
        if exc.code:
            body.update(code=exc.code, field=exc.field)
        return body, exc.status

    return jsonify(_serialize_me(user))

@bp.post("/social")
@rate_limited("login")
def social_sign_in():
    """auth.social-sign-in rules 1–3: sign in (or link) with a Google or Apple ID token."""
    from padel_app.services.social_auth_service import SocialAuthError, resolve

    data = request.get_json(silent=True) or {}
    try:
        kind, result = resolve(data.get("provider"), data.get("idToken"), data.get("nonce"), data.get("name"))
    except SocialAuthError as err:
        return {"error": err.code}, err.status
    if kind == "user":
        return _signed_in_answer(result)
    return {"needsProfile": True, "signupTicket": result["ticket"], "name": result["name"], "email": result["email"]}


@bp.post("/social/complete")
@rate_limited("register")
def social_sign_up_complete():
    """auth.social-sign-in rule 4: create the account for a verified provider identity."""
    from padel_app.services.registration_service import RegistrationError, complete_social_signup
    from padel_app.services.social_auth_service import SocialAuthError

    data = request.get_json(silent=True) or {}
    try:
        user = complete_social_signup(data.get("signupTicket"), data)
    except SocialAuthError as err:
        return {"error": err.code}, err.status
    except RegistrationError as err:
        body = {"error": err.message, "field": err.field}
        if err.code:
            body["code"] = err.code
        return body, err.status
    return _signed_in_answer(user)
