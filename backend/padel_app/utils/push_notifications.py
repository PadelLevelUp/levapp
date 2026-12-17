# Audit findings (Phase 1):
# - Message send flow: /api/app/message -> create_message_service().
# - SSE presence tracking is global-only (padel_app/realtime.py), without user-level connectivity state.
# - ORM stack is Flask-SQLAlchemy models + Alembic migrations.
# - API auth pattern is flask-jwt-extended.
# - Env loading is configured in backend/app.py for local dev (.env.local.dev).
import json
import logging
import os

from pywebpush import webpush, WebPushException

from padel_app.models import PushSubscription
from padel_app.sql_db import db


logger = logging.getLogger(__name__)


#: The fields a web push may carry beyond today's ``{title, body, url}`` (notifications.push-actions
#: rule 12, PAD-936); none is set unless the caller passes ``extra``.
WEB_PUSH_EXTRA_FIELDS = ("messageId", "conversationId", "actions")


def web_push_body(title, body, url, extra=None) -> str:
    """The JSON a browser receives: today's three fields, then rule 12's when ``extra`` has them."""
    data = {"title": title, "body": body, "url": url}
    for key in WEB_PUSH_EXTRA_FIELDS:
        if extra and extra.get(key) is not None:
            data[key] = extra[key]
    return json.dumps(data)


def send_push_notification(user_id, title, body, url="/", extra=None):
    from padel_app.utils.view_as import suppressed

    # admin.approvals-and-users rule 9 (PAD-532): nothing leaves under a view-as token.
    if suppressed("webpush"):
        return False
    # One delivery per browser (PAD-753). Read up front: an inline delivery that drops a dead
    # browser commits, which would expire the rows still to send.
    subscriptions = [
        (s.id, s.subscription_json)
        for s in PushSubscription.query.filter_by(user_id=user_id).order_by(PushSubscription.id).all()
    ]
    if not subscriptions:
        return False

    vapid_public_key = os.getenv("VAPID_PUBLIC_KEY")
    vapid_private_key = os.getenv("VAPID_PRIVATE_KEY")
    vapid_claims_email = os.getenv("VAPID_CLAIMS_EMAIL")
    if not vapid_public_key or not vapid_private_key or not vapid_claims_email:
        logger.warning("VAPID env vars are not configured; skipping push notification")
        return False
    from padel_app.utils import push_outbox

    # PAD-699 (rule 10a): a row in the outbox; the drainer looks the subscription and VAPID up again
    # when it sends, so neither the endpoint nor the key is stored. One row per browser, named by id,
    # so a retry resends only to the one that failed (PAD-753).
    if push_outbox.enabled():
        return any([
            push_outbox.enqueue("webpush", user_id,
                                {"title": title, "body": body, "url": url, "subscriptionId": subscription_id,
                                 **{k: extra[k] for k in WEB_PUSH_EXTRA_FIELDS if extra and extra.get(k) is not None}})
            for subscription_id, _ in subscriptions
        ])
    payload = web_push_body(title, body, url, extra)

    # PAD-294 (messaging.push-notifications rule 10): the lookup above ran on
    # the caller; the network call runs on the bounded sender's worker, so the
    # caller's DB connection is not held across the round trip. Inline under
    # the test config. Returns False when the queue is full (dropped, logged).
    from padel_app.utils.push_sender import submit

    return any([
        submit(
            _deliver_web_push,
            user_id,
            subscription_id,
            subscription_json,
            payload,
            vapid_private_key,
            # A dict of its own: pywebpush writes the endpoint's `aud` into the claims it is given.
            {"sub": vapid_claims_email},
            label=f"web push for user {user_id}",
        )
        for subscription_id, subscription_json in subscriptions
    ])


def _deliver_web_push(user_id, subscription_id, subscription_json, payload,
                      vapid_private_key, vapid_claims) -> bool:
    """The HTTP half, on the sender's worker (or inline): send, and on a
    404/410 delete the subscription by id under the worker's own session."""
    return _deliver_web_push_outcome(user_id, subscription_id, subscription_json, payload,
                                     vapid_private_key, vapid_claims)[0] == "sent"


def _deliver_web_push_outcome(user_id, subscription_id, subscription_json, payload,
                              vapid_private_key, vapid_claims) -> tuple[str, str | None]:
    """`_deliver_web_push`, answering `(outcome, detail)` for the push outbox (PAD-699): `sent`; `skip`
    when the subscription is gone (404/410, which also deletes it); `retry` for anything else (429,
    5xx, a connection failure). `detail` is the class and status, never the endpoint (B-254)."""
    try:
        webpush(
            subscription_info=json.loads(subscription_json),
            data=payload,
            vapid_private_key=vapid_private_key,
            vapid_claims=vapid_claims,
        )
        return "sent", None
    except WebPushException as exc:
        status_code = getattr(getattr(exc, "response", None), "status_code", None)
        # admin.engine-health rule 3 (PAD-534): the status, never the endpoint.
        from padel_app.services import delivery_incidents
        delivery_incidents.record("push_failed", "webpush", user_id=user_id, error=exc,
                                  detail=f"status={status_code}")
        if status_code in (404, 410):
            logger.info(
                "Deleting invalid push subscription for user_id=%s (status=%s)",
                user_id,
                status_code,
            )
            # Only the subscription this push was sent to: save-subscription
            # refreshes the SAME row in place, so a browser that re-subscribed
            # while this push was on the wire must keep its new endpoint.
            stale = db.session.get(PushSubscription, subscription_id)
            if stale is not None and stale.subscription_json == subscription_json:
                db.session.delete(stale)
                db.session.commit()
            else:
                logger.info(
                    "Push subscription for user_id=%s was replaced while the push was in flight; kept",
                    user_id,
                )
        else:
            # B-254: the class and the HTTP status, never the text: pywebpush quotes the
            # subscription endpoint, a URL that works as a capability for that browser.
            logger.warning(
                "Failed to send push notification for user_id=%s: %s (status=%s)",
                user_id, type(exc).__name__, status_code,
            )
        if status_code in (404, 410):
            return "skip", f"status={status_code}"
        return "retry", f"{type(exc).__name__} status={status_code}"
    except Exception as exc:
        # B-254: the class only; the text can carry the endpoint.
        logger.warning(
            "Unexpected push notification failure for user_id=%s: %s", user_id, type(exc).__name__
        )
        from padel_app.services import delivery_incidents
        delivery_incidents.record("push_failed", "webpush", user_id=user_id, error=exc)
        return "retry", type(exc).__name__
