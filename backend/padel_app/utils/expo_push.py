# Phase 5 — native (Expo) push sender.
# - Mirrors padel_app/utils/push_notifications.py (the existing VAPID/Web-Push
#   sender) in style: best-effort, never raises into the caller, logs and
#   swallows failures.
# - No `exponent_server_sdk` dependency in pyproject.toml, so this posts
#   directly to the raw Expo HTTP push API (https://exp.host/--/api/v2/push/send)
#   using `requests` (already a transitive dependency, importable in this venv).
# - Batches in groups of <=100 tokens per request (Expo's documented limit).
# - Parses tickets for a `DeviceNotRegistered` error and deletes the stale
#   DeviceToken row for that token (cleanup on the caller's behalf).
import logging
import os

import requests

from padel_app.models import DeviceToken, User
from padel_app.sql_db import db


logger = logging.getLogger(__name__)

EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send"
_BATCH_SIZE = 100
#: Android notification channel the client creates (expoPushRegistrar.ts and
#: app.json's expo-notifications `defaultChannel`). iOS ignores the field.
ANDROID_CHANNEL_ID = "default"


def _headers() -> dict:
    """Request headers for the Expo push API (messaging.push-notifications rule 11c).

    EXPO_ACCESS_TOKEN is the flag: unset or blank, the headers are exactly what
    they were before PAD-307; set, the bearer token is added (the Expo project
    can be configured to require one — an owner step, see the wave C runbook).
    Read per call so a rotated token needs no restart.
    """
    headers = {"Accept": "application/json", "Content-Type": "application/json"}
    token = (os.getenv("EXPO_ACCESS_TOKEN") or "").strip()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


def expo_push_disabled() -> bool:
    """PAD-624: ``EXPO_PUSH_DISABLED`` set to a true value (staging) stops every Expo send before any
    request. Production does not set it. Read on each call, so a test or an env change applies at once."""
    return (os.getenv("EXPO_PUSH_DISABLED") or "").strip().lower() in ("1", "true", "yes", "on")


def _token_tail(token) -> str:
    """B-254: enough of a device token to tell two devices apart in a log, never the whole token."""
    core = str(token or "")
    if core.endswith("]"):
        core = core[:-1]
    return f"...{core[-6:]}"


def _chunks(items, size):
    for i in range(0, len(items), size):
        yield items[i : i + size]


def send_expo_push(
    tokens: list[str], title, body, data: dict | None = None, badge: int | None = None,
    sound: str | None = None, user_id=None, category: str | None = None,
) -> bool:
    """Best-effort Expo push send to one or more Expo push tokens.

    Never raises — logs and returns False on any failure so callers can treat
    this exactly like the existing web-push helper (fire-and-forget).
    Deletes DeviceToken rows for tokens Expo reports as no longer registered.

    `badge` sets the iOS home-screen icon badge. It is omitted from the
    payload when None, which leaves whatever the device already shows
    untouched — so callers that do not own a count must not pass 0 to "mean"
    unknown. Pass the recipient's real unread total; 0 clears the badge
    (PAD-153).

    `sound` ("default") makes iOS play the system sound for the push; omitted when None, so the
    push is silent (notifications.notification-sound rule 5).

    `user_id` names the recipient on the tickets kept for their receipts (rule 10b).

    `category` ("answer_yes_no") adds `categoryId`, the notification's buttons; omitted when None,
    so the payload is exactly what it was before PAD-936 (notifications.push-actions rule 4).
    """
    return send_expo_push_outcome(tokens, title, body, data, badge=badge, sound=sound,
                                  user_id=user_id, category=category)[0] == SENT


#: The three outcomes a push outbox row can take from one send (PAD-699, architecture review R2).
SENT, RETRY, SKIP = "sent", "retry", "skip"


def send_expo_push_outcome(
    tokens: list[str], title, body, data: dict | None = None, badge: int | None = None,
    sound: str | None = None, user_id=None, outbox_id=None, category: str | None = None,
) -> tuple[str, str | None]:
    """`send_expo_push`, answering `(outcome, detail)` for the push outbox. `sent` as soon as any token
    accepted (a retry never re-sends to a token that accepted); `skip` when there is nothing to send
    to (no tokens, Expo disabled here, every token DeviceNotRegistered); `retry` otherwise (HTTP or
    parse failure, rate limits, unknown ticket errors). `detail` names a class or code, never a
    token. Each `ok` ticket is kept, with `user_id` and `outbox_id`, for its receipt (rule 10b)."""
    tokens = [t for t in (tokens or []) if t]
    if not tokens:
        return SKIP, "no device"
    if expo_push_disabled():
        # PAD-624: staging builds share production's Expo project, so a phone that ever ran the
        # staging app keeps its token in the production app. Staging must never reach it.
        logger.info("Expo push disabled in this environment (EXPO_PUSH_DISABLED); %d token(s) skipped", len(tokens))
        return SKIP, "expo disabled"

    data = data or {}
    any_success = False
    transient = None
    other_errors = []

    for batch in _chunks(tokens, _BATCH_SIZE):
        messages = [
            {
                "to": token,
                "title": title,
                "body": body,
                "data": data,
                # Only sent when the caller knows the count; see the docstring.
                **({"badge": badge} if badge is not None else {}),
                # PAD-680, PAD-743: only for a recipient whose notification sound is on.
                **({"sound": sound} if sound is not None else {}),
                # PAD-307 (rule 11a): Android delivery — the client's channel and a
                # heads-up priority. iOS ignores both; Expo passes them to FCM.
                "channelId": ANDROID_CHANNEL_ID,
                "priority": "high",
                # PAD-936 (notifications.push-actions rule 4): only for a declaring build's token.
                **({"categoryId": category} if category else {}),
            }
            for token in batch
        ]
        try:
            response = requests.post(
                EXPO_PUSH_URL,
                json=messages,
                headers=_headers(),
                timeout=10,
            )
            response.raise_for_status()
        except Exception as exc:
            logger.warning("Failed to send Expo push notification batch: %s", exc)
            status = getattr(getattr(exc, "response", None), "status_code", None)
            transient = f"{type(exc).__name__}" + (f" status={status}" if status else "")
            continue

        try:
            payload = response.json()
        except Exception as exc:
            logger.warning("Failed to parse Expo push response: %s", exc)
            transient = type(exc).__name__
            continue

        tickets = payload.get("data", [])
        accepted = []
        for token, ticket in zip(batch, tickets):
            status = ticket.get("status") if isinstance(ticket, dict) else None
            if status == "ok":
                any_success = True
                accepted.append((token, ticket.get("id")))
                continue

            error_type = (ticket.get("details") or {}).get("error") if isinstance(ticket, dict) else None
            # admin.engine-health rule 3 (PAD-534): Expo's error code, never the token.
            _record_expo_failure(token, error_type)
            if error_type == "DeviceNotRegistered":
                # WARNING, not INFO: the app configures no logging, so the
                # root logger sits at the default WARNING and INFO never
                # reaches stderr. Losing a device token silently is exactly
                # what made PAD-118 ("no push arrived") undiagnosable.
                logger.warning(
                    "Deleting stale Expo device token (DeviceNotRegistered): %s", _token_tail(token)
                )
                # Rule 9 (PAD-269): several users may hold the token; retire it for all.
                if DeviceToken.query.filter_by(token=token).delete(synchronize_session=False):
                    db.session.commit()
            else:
                other_errors.append(error_type or "unknown")
                # B-254: the status and Expo's error code, not the receipt's message (it quotes
                # the whole token).
                logger.warning(
                    "Expo push ticket error for token=%s: status=%s error=%s",
                    _token_tail(token),
                    ticket.get("status") if isinstance(ticket, dict) else None,
                    error_type,
                )
        if accepted:
            from padel_app.services import push_receipts

            push_receipts.keep(accepted, user_id=user_id, outbox_id=outbox_id)

    if any_success:
        return SENT, None
    if transient:
        return RETRY, transient[:120]
    if other_errors:
        return RETRY, f"error={other_errors[0]}"[:120]
    return SKIP, "DeviceNotRegistered"


def _record_expo_failure(token, error_type) -> None:
    """admin.engine-health rule 3: never into the send path. The device lookup is inside the guard
    too (#589 review: a raising lookup escaped `send_expo_push`)."""
    try:
        from padel_app.services import delivery_incidents

        row = DeviceToken.query.filter_by(token=token).first()
        platform = (getattr(row, "platform", None) or "").lower()
        channel = "apns" if platform == "ios" else "fcm" if platform == "android" else "expo"
        delivery_incidents.record("push_failed", channel, user_id=getattr(row, "user_id", None),
                                  detail=f"error={error_type}")
    except Exception as exc:  # noqa: BLE001 — B-254: the class only
        logger.warning("expo push incident could not be recorded: %s", type(exc).__name__)


def sound_groups(user_id, rows) -> dict:
    """notifications.notification-sound rule 5 (PAD-680, PAD-743), read on a thread with a session:
    while the recipient's switch is on and the capability is not switched off, `sound` for every iOS
    token (a token with no recorded platform counts as iOS) and for any other platform's token only if
    its build declared the capability; every other token stays silent.
    `{"default": [...], None: [...]}`. The push outbox's drainer makes the same decision when it sends
    (PAD-699)."""
    from padel_app.utils.client_capabilities import NOTIFICATION_SOUND, switched_off

    user = db.session.get(User, user_id)
    sound_on = (user is None or user.notif_sound is not False) and not (
        switched_off().get(NOTIFICATION_SOUND) or {}
    ).get("off")

    def sounds(row) -> bool:
        return sound_on and ((row.platform or "ios").lower() == "ios" or bool(row.sound_capable))

    return {
        "default": [r.token for r in rows if sounds(r)],
        None: [r.token for r in rows if not sounds(r)],
    }


def delivery_groups(user_id, rows, category=None) -> list[tuple]:
    """`sound_groups`, each split again by the Yes/No category (notifications.push-actions rule 4,
    PAD-936): `(sound, category, tokens)` per non-empty group. A push with no `category` (most of
    them) is grouped by sound alone, exactly as before. Otherwise the category goes only to a token
    whose build declared `push-actions`, and to none while that capability is switched off; every
    other token gets the same message without it. Both send paths (in memory and the outbox's
    drainer) decide here."""
    groups = sound_groups(user_id, rows)
    if not category:
        return [(sound, None, tokens) for sound, tokens in groups.items() if tokens]
    from padel_app.utils.client_capabilities import PUSH_ACTIONS, switched_off

    if (switched_off().get(PUSH_ACTIONS) or {}).get("off"):
        return [(sound, None, tokens) for sound, tokens in groups.items() if tokens]
    capable = {r.token for r in rows if r.push_actions_capable}
    out = []
    for sound, tokens in groups.items():
        with_buttons = [t for t in tokens if t in capable]
        without = [t for t in tokens if t not in capable]
        if with_buttons:
            out.append((sound, category, with_buttons))
        if without:
            out.append((sound, None, without))
    return out


def send_expo_push_to_user(
    user_id, title, body, data: dict | None = None, badge: int | None = None,
    category: str | None = None,
) -> bool:
    """Look up the user's registered device tokens on the caller and hand the
    HTTP call to the bounded sender (PAD-294; messaging.push-notifications
    rule 10). Best-effort — no-ops (and never raises) when the user has no
    registered devices, mirroring send_push_notification's "no subscription
    -> return False". Returns False too when the queue is full and the push
    was dropped (logged). Inline under the test config.
    """
    from padel_app.utils.view_as import suppressed

    # admin.approvals-and-users rule 9 (PAD-532): nothing leaves under a view-as token.
    if suppressed("expo"):
        return False
    if not user_id:
        return False
    rows = DeviceToken.query.filter_by(user_id=user_id).all()
    if not rows:
        return False
    from padel_app.utils import push_outbox

    # PAD-699 (rule 10a): a row in the outbox. The drainer looks the tokens up again when it sends
    # and makes the sound decision below there, so a switch or a device changed meanwhile counts.
    if push_outbox.enabled():
        payload = {"title": title, "body": body, "data": data or {}, "badge": badge}
        if category:
            payload["category"] = category  # PAD-936: decided per token when the row is sent
        return push_outbox.enqueue("expo", user_id, payload)
    from padel_app.utils.push_sender import submit

    sent = False
    for sound, group_category, tokens in delivery_groups(user_id, rows, category):
        sent = submit(send_expo_push, tokens, title, body, data, badge=badge, sound=sound,
                      user_id=user_id, category=group_category,
                      label=f"expo push for user {user_id}") or sent
    return sent
