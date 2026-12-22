"""client.usage-events (PAD-957): the usage-events route and the person's opt-out.

``POST /api/app/usage-events`` takes a batch from web or iOS, signed in or not (rule 8), and answers 202
whether or not anything is forwarded (switch off, opted out, every event dropped), so the outside sees no
difference (rules 7, 9). It is throttled per IP and size-capped (rule 12). ``GET``/``PUT
/api/app/me/usage-events`` read and write the signed-in person's opt-out (rule 9).

Nothing in the apps calls these yet: the client wave follows the owner's legal check (spec, Waves).
"""
from flask import Blueprint, current_app, jsonify, request
from flask_jwt_extended import get_jwt_identity, jwt_required

from padel_app.models import User
from padel_app.services import usage_events
from padel_app.sql_db import db
from padel_app.utils.rate_limit import rate_limited

bp = Blueprint("usage_events_api", __name__, url_prefix="/api/app")


def _signed_in_user():
    identity = get_jwt_identity()
    if identity is None:
        return None
    try:
        return db.session.get(User, int(identity))
    except (TypeError, ValueError):
        return None


@bp.post("/usage-events")
@rate_limited("usage_events")
@jwt_required(optional=True)
def post_usage_events():
    if (request.content_length or 0) > usage_events.MAX_BODY_BYTES:
        return jsonify({"error": "TOO_LARGE"}), 413
    raw = request.get_data(cache=True)
    if len(raw) > usage_events.MAX_BODY_BYTES:
        return jsonify({"error": "TOO_LARGE"}), 413
    try:
        batch = usage_events.parse_batch(request.get_json(silent=True))
    except usage_events.BadBatch:
        return jsonify({"error": "BAD_BATCH"}), 400

    response = jsonify({"accepted": True})
    response.status_code = 202
    if not usage_events.enabled():
        return response
    user = _signed_in_user()
    if user is not None and user.usage_events_opt_out:
        return response
    events = usage_events.build(batch, user)
    if events:
        cfg = current_app.config
        api_key, host = cfg["POSTHOG_PROJECT_KEY"], cfg.get("POSTHOG_HOST") or "https://eu.i.posthog.com"
        response.call_on_close(lambda: usage_events.forward(events, api_key, host))
    return response


@bp.get("/me/usage-events")
@jwt_required()
def get_usage_events_opt_out():
    user = _signed_in_user()
    if user is None:
        return jsonify({"error": "NOT_FOUND"}), 404
    return jsonify({"optOut": bool(user.usage_events_opt_out)})


@bp.put("/me/usage-events")
@jwt_required()
def put_usage_events_opt_out():
    user = _signed_in_user()
    if user is None:
        return jsonify({"error": "NOT_FOUND"}), 404
    body = request.get_json(silent=True) or {}
    value = body.get("optOut")
    if not isinstance(value, bool):
        return jsonify({"error": "BAD_REQUEST"}), 400
    user.usage_events_opt_out = value
    db.session.commit()
    return jsonify({"optOut": value})
