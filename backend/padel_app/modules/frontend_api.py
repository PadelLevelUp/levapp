from flask import Blueprint, Response, abort, current_app, g, jsonify, request
from padel_app.utils.debug_flags import debug_endpoints_enabled
from padel_app.utils.rate_limit import rate_limited
from werkzeug.exceptions import HTTPException
from datetime import datetime, timezone
from dateutil import parser
import json
import re
import queue
from flask_jwt_extended import jwt_required, get_jwt_identity, create_access_token


from padel_app.utils.dates import club_now_naive
from padel_app.models import *
from padel_app.models import User
from padel_app.realtime import STOP, stream_count, try_subscribe, unsubscribe
from padel_app.serializers.calendar_event import serialize_calendar_event
from padel_app.serializers.lesson import (
    serialize_lesson_instance,
    serialize_class_instance,
)
from padel_app.serializers.user import serialize_user, serialize_user_public
from padel_app.utils.tokens import issue_access_token
from padel_app.tools.username_tools import is_placeholder_username
from padel_app.serializers.presence import serialize_presence, serialize_presences
from padel_app.serializers.calendar import serialize_calendar_block
from padel_app.serializers.message import serialize_message
from padel_app.serializers.conversation import (
    serialize_conversation_detail,
    serialize_conversations,
)
from padel_app.serializers.coach_level import serialize_coach_level
from padel_app.model import NotNullableFieldError
from padel_app.services.season_service import (
    InvalidSeasonError,
    delete_definition,
    legacy_season_list,
    save_definition,
    serialize_definition,
)

from padel_app.helpers.calendar_helpers import (
    load_lessons_for_coach,
    load_lesson_instances_for_coach,
    load_lessons_for_player,
    load_lesson_instances_for_player,
    load_open_spot_events_for_player,
    annotate_own_relations,
    load_relation_events_for_player,
    build_lesson_events,
    load_calendar_blocks_for_user,
    build_block_events,
)
from padel_app.helpers.dashboard_services import build_dashboard_payload

from padel_app.services.lesson_service import (
    EndBeforeStartError,
    get_or_materialize_instance,
    add_class_service,
    confirm_presences_service,
    get_lesson_instances_in_range,
    edit_class_service,
    lesson_cancellations,
    parse_cancel_reason,
    parse_message_override,
    remove_class_service,
)
from padel_app.services.player_service import (
    require_adults_confirmation,
    get_players_list,
    get_player_profile,
    add_player_service,
    edit_player_service,
    remove_player_service,
    get_coach_players_list,
    get_coach_players_paginated,
)
from padel_app.services.user_service import (
    activate_user_service,
)
from padel_app.services.attendance_history_service import (
    build_absence_history,
    build_attendance_history,
    default_range as default_attendance_range,
)
from padel_app.services.presence_overview_service import (
    build_presence_stats,
    build_presence_trend,
    default_overview_range,
    list_pending_validation,
    count_pending_validation,
    count_pending_validation_total,
    unvalidate_instance,
)
from padel_app.services.class_request_service import (
    answer_proposal_service,
    coaches_for_player,
    create_class_request_service,
    decide_class_request_service,
    free_blocks,
    list_requests_for,
    serialize_class_request,
    withdraw_class_request_service,
    counter_proposal_service,
)
from padel_app.services.class_join_request_service import (
    create_join_request_service,
    decide_join_request_service,
    serialize_join_request,
    withdraw_join_request_service,
)
from padel_app.services.club_service import (
    create_coach_invitation_service,
    get_coach_invitation_service,
    accept_coach_invitation_service,
    revoke_coach_invitation_service,
    revoke_coach_invitation_by_id_service,
    list_coach_invitations_service,
    search_clubs_service,
    serialize_club_search_result,
    create_club_join_request_service,
    list_club_join_requests_service,
    decide_club_join_request_service,
    withdraw_club_join_request_service,
    serialize_club_join_request,
)
from padel_app.services.player_invitation_service import (
    create_incomplete_player_service,
    get_player_invitation_service,
    accept_player_invitation_service,
    revoke_player_invitation_service,
)
from padel_app.services.player_join_service import (
    mint_join_token_service,
    get_active_join_token_service,
    get_join_token_preview_service,
    accept_join_token_service,
)
from padel_app.services.coach_service import (
    upsert_coach_levels,
    upsert_evaluation_categories,
    add_coach_note_service,
    add_evaluation_entry_service,
)
from padel_app.services.messaging_service import (
    get_unread_count,
    create_message_service,
    edit_message_service,
    delete_message_service,
    toggle_reaction_service,
    get_user_conversations,
    conversation_messages_page,
    get_conversation_for_detail,
    create_conversation_service,
    mark_conversation_read_service,
    block_user_service,
    unblock_user_service,
    get_blocked_users_service,
    get_messageable_users_service,
    report_message_service,
)
from padel_app.services.calendar_service import (
    add_event_service,
    edit_event_service,
    reschedule_block_service,
    remove_block_service,
)
from padel_app.services.student_availability_service import (
    list_student_blockers,
    create_student_blocker,
    update_student_blocker,
    delete_student_blocker,
    ScheduleError,
    put_student_schedule,
    delete_student_schedule,
    parse_schedule,
)
from padel_app.services.blocker_covered_service import snapshot as block_snapshot
from padel_app.services.blocker_decline_service import mark_saved
from padel_app.services.ai_service import stream_import_analysis
from padel_app.services.import_service import (
    bulk_create_coach_levels,
    bulk_create_evaluation_categories,
    bulk_create_players,
    bulk_create_lessons,
    bulk_create_player_lesson_associations,
    bulk_create_presences,
    bulk_create_evaluation_entries,
    bulk_create_coach_notes,
)

bp = Blueprint("frontend_api", __name__, url_prefix="/api/app")


# -------------------------------------------------------------------
# Health check
# -------------------------------------------------------------------

_schema_reading = {"at": None, "value": None}
SCHEMA_READING_TTL = 10.0


def _cached_schema_state():
    """The schema state, read at most every SCHEMA_READING_TTL seconds (PAD-696)."""
    import time as _time
    from padel_app import schema_state as _ss
    from padel_app.sql_db import db

    now = _time.monotonic()
    if _schema_reading["at"] is None or now - _schema_reading["at"] >= SCHEMA_READING_TTL:
        with db.engine.connect() as connection:
            _schema_reading["value"] = _ss.schema_state(connection)[0]
        _schema_reading["at"] = now
    return _schema_reading["value"]


@bp.get("/livez")
def livez():
    """Liveness (PAD-696, delivery.zero-downtime-deploy rule 11): the process answers. No database
    call, so a database blip never gets the container killed."""
    return jsonify({"status": "ok"})


@bp.get("/healthz")
def healthz():
    """Readiness (PAD-696, delivery.zero-downtime-deploy rule 11): 200 when the DB is reachable and,
    with SCHEMA_GATE on (the image), the schema is not behind this code's head; a DB ahead of it
    (a newer release migrated it) is ready, reported as schema_ahead. In TEST_MODE the scheduler
    must also have initialised. Used by rollout.sh, the staging sync and Playwright's webServer."""
    from sqlalchemy import text
    from padel_app.sql_db import db
    from padel_app.scheduler import ensure_scheduler_ready
    from padel_app import schema_state as _ss
    import os as _os

    try:
        db.session.execute(text("SELECT 1"))
    except Exception as exc:
        return jsonify({"status": "db_unreachable", "error": str(exc)}), 503

    if _os.environ.get("TEST_MODE", "").lower() == "true":
        try:
            ensure_scheduler_ready()
        except Exception as exc:
            return jsonify({"status": "scheduler_not_ready", "error": str(exc)}), 503

    if _ss.gate_enabled():
        try:
            state = _cached_schema_state()
        except Exception as exc:
            return jsonify({"status": "db_unreachable", "error": str(exc)}), 503
        if state in (_ss.BEHIND, _ss.EMPTY):
            return jsonify({"status": "schema_behind"}), 503
        if state == _ss.AHEAD:
            return jsonify({"status": "schema_ahead"})

    # delivery.events-role (PAD-697): an events process is ready only on the Postgres broker with
    # its listener LISTENing. The API has no such condition (a LISTEN outage must not unready it).
    from padel_app.events_role import readiness_problem

    problem = readiness_problem()
    if problem:
        return jsonify({"status": problem}), 503

    return jsonify({"status": "ok"})


# -------------------------------------------------------------------
# Request context helpers
# -------------------------------------------------------------------

def current_user():
    if 'current_user' not in g:
        user_id = get_jwt_identity()
        if user_id is None:
            abort(401, "Missing or invalid JWT")

        g.current_user = (
            User.query.get_or_404(int(user_id))
        )
    return g.current_user

def current_coach():
    if 'current_coach' not in g:
        user = current_user()
        if not user.coach:
            g.current_coach = None
        g.current_coach = user.coach
    return g.current_coach

def current_player():
    if 'current_player' not in g:
        user = current_user()
        if not user.player:
            g.current_player = None
        g.current_player = user.player
    return g.current_player

def current_club():
    # PAD-103: a club is always reached *through* a coach. Resolving it with the
    # nullable `current_coach()` turned every student caller into an
    # `AttributeError` -> 500; `require_coach()` makes it the 403 it always
    # should have been. `require_coach` is defined below — Python resolves it at
    # call time, so the ordering is fine.
    coach = require_coach()
    return coach.current_club


# -------------------------------------------------------------------
# Authorization helpers (PAD-92)
# -------------------------------------------------------------------
# Until PAD-92 a large part of this blueprint carried no auth decorator at all,
# and the services behind it read `coachId` / `playerId` / `id` straight out of
# the request body. Adding `@jwt_required()` on its own would only have turned an
# anonymous hole into an IDOR: any logged-in user could still edit or delete
# another coach's players, classes, levels and notes.
#
# The rule these helpers enforce, matching RULES.md #2 ("coach-scoped data"):
#   * the acting coach is always derived from the JWT, never from the body;
#   * a body-supplied owner id is only ever accepted when it matches the JWT's;
#   * touching a row owned by somebody else is 403, not 404, and never mutates.
#
# PAD-103 closed the other half of the same hole. PAD-92 only applied
# `require_coach()` to the `delete/*` routes; every other coach-only route still
# started from the nullable `current_coach()` and dereferenced it, so a caller
# with a *player* profile and no coach profile — a student — produced an
# unhandled `AttributeError` (500) instead of a 403. That is the same class of
# bug: the caller's role was never actually checked, it just happened to crash.
# Every coach-only route now goes through `require_coach()`; the routes that
# legitimately serve students (`/calendar`, `/dashboard`, `/class_instance`,
# `/calendar_event`, `/lesson_instance/<id>/presences`, `/availability_blockers`)
# keep their explicit `current_coach() is None` student branch and must NOT be
# converted.


def require_coach():
    """Return the calling ``Coach``, or 403 when the caller has no coach profile.

    Use this on every coach-only route. ``current_coach()`` returns ``None`` for
    a user with only a player profile, and dereferencing that (``coach.id``, or
    ``current_club()``) raises an unhandled AttributeError — the caller then gets
    a 500 where the API means "not allowed" (PAD-103, PAD-116).

    DO NOT convert these routes: they branch on ``current_coach() is None`` on
    purpose, to serve students their own data. Hardening them would lock a
    student out of their own calendar::

        /calendar   /dashboard   /class_instance   /calendar_event
        /lesson_instance/<id>/presences            /availability_blockers

    ``test_training_players_role_authz.py`` asserts both halves of this comment,
    so the list is executable rather than advisory.
    """
    coach = current_coach()
    if coach is None:
        abort(403, "User is not a coach")
    # auth.coach-approval rule 8: a self-registered coach who has not been
    # approved by a superadmin has no coach powers yet. Per-user routes
    # (/api/auth/me etc.) live on another blueprint and are unaffected.
    if coach.approval_status != "approved":
        abort(403, "COACH_NOT_APPROVED")
    return coach


def require_club():
    """Return the acting coach's current club, or 409 NO_CLUB.

    clubs.join-request rule 8: an approved coach with no club yet (they have
    not created one nor been accepted into one) must get a deliberate 409 on
    club-scoped routes, never a 500 from dereferencing ``None``.
    """
    club = current_club()
    if club is None:
        abort(409, "NO_CLUB")
    return club


def require_superadmin():
    """Return the calling ``User``, or 403 unless ``is_superadmin`` (auth.coach-approval)."""
    user = current_user()
    if not user.is_superadmin:
        abort(403, "Superadmin required")
    return user


@bp.errorhandler(HTTPException)
def _json_http_error(exc):
    """Every abort() on this blueprint answers JSON ``{"error": <description>}``.

    Clients branch on codes such as ``COACH_NOT_APPROVED`` and ``NO_CLUB``;
    Flask's default HTML error page would hide them.
    """
    return jsonify({"error": exc.description}), exc.code


@bp.errorhandler(EndBeforeStartError)
def _json_end_before_start(exc):
    """classes.create rule 8e: add_class (and every path through add_class_service) refuses an end at or
    before the start with the code the web form's refusal reads."""
    return jsonify(EndBeforeStartError.body), 400


@bp.errorhandler(NotNullableFieldError)
def _json_not_nullable(exc):
    """PAD-385 (B-136): a client sent an empty value for a field that cannot be empty.

    Raised by ``update_with_dict(write_none=True)`` before anything is written; the
    session is rolled back all the same so a half-built request leaves nothing behind.
    Inert until a route reads its form in present mode (PAD-386 onwards).
    """
    from padel_app.sql_db import db

    db.session.rollback()
    return jsonify({"error": "invalid_fields", "fields": exc.fields}), 400


def assert_acting_coach(coach, claimed_coach_id):
    """Reject a request whose body claims to act as a *different* coach.

    The body value is legacy payload shape — the apps still send `coachId`. We
    keep accepting it, but only as an assertion: it must agree with the JWT.
    """
    if claimed_coach_id in (None, ""):
        return
    try:
        claimed = int(claimed_coach_id)
    except (TypeError, ValueError):
        abort(400, "coachId must be an integer")
    if claimed != coach.id:
        abort(403, "Not authorized to act on behalf of another coach")


def _required_int_id(data, key="id"):
    """Read a required integer id out of a JSON body (400 when absent/invalid)."""
    raw = (data or {}).get(key)
    if raw in (None, ""):
        abort(400, f"{key} is required")
    try:
        return int(raw)
    except (TypeError, ValueError):
        abort(400, f"{key} must be an integer")


def coach_owns_lesson(coach, lesson):
    if lesson is None:
        return False
    return any(rel.coach_id == coach.id for rel in lesson.coaches_relations)


def coach_owns_instance(coach, instance):
    """A coach owns an instance directly, or through its parent lesson."""
    if instance is None:
        return False
    # PAD-275 rule 4: the instance's own coaches when it has any, else the lesson's.
    from padel_app.services.lesson_service import coaches_for

    return any(c.id == coach.id for c in coaches_for(instance))


def require_owned_class(coach, model_name, class_id):
    """Load a Lesson/LessonInstance and assert the calling coach owns it."""
    normalized = (model_name or "").strip().lower()
    if normalized == "lesson":
        obj = Lesson.query.get_or_404(class_id)
        owned = coach_owns_lesson(coach, obj)
    elif normalized in ("lessoninstance", "lesson_instance"):
        obj = LessonInstance.query.get_or_404(class_id)
        owned = coach_owns_instance(coach, obj)
    else:
        abort(400, "Unsupported model")

    if not owned:
        abort(403, "Not authorized to modify this class")
    return obj


def _student_enrolled(player, lesson_id, instance_id=None):
    """A student is "in" a class when they hold an instance link, a presence
    row for the instance, or a lesson-level enrolment (recurring series)."""
    if player is None:
        return False
    if instance_id is not None:
        # PAD-259: the presence row is the enrolment.
        if Presence.query.filter_by(
            player_id=player.id, lesson_instance_id=instance_id
        ).first() is not None:
            return True
    if lesson_id is not None:
        return Association_PlayerLesson.query.filter_by(
            player_id=player.id, lesson_id=lesson_id
        ).first() is not None
    return False


def require_readable_class(model_name, obj, occurrence_date=None):
    """PAD-257 / audit H1 — classes.detail-visibility rule 5.

    The id-keyed class reads used to stop at a role check, so a coach of ANY
    club could read ANY class with every participant's email and phone, and
    any student could read any class. Now the caller must be the owning coach,
    a coach of the class's club (colleagues cover for each other), or a
    student enrolled in it. Call AFTER get_or_404 so an unknown id stays 404,
    as the PAD-92 write guards do.
    """
    normalized = (model_name or "").strip().lower()
    is_lesson = normalized == "lesson"
    lesson = obj if is_lesson else obj.lesson
    instance_id = None if is_lesson else obj.id

    coach = current_coach()
    if coach is not None:
        owned = coach_owns_lesson(coach, obj) if is_lesson else coach_owns_instance(coach, obj)
        club_id = getattr(lesson, "club_id", None)
        same_club = club_id is not None and Association_CoachClub.query.filter_by(
            coach_id=coach.id, club_id=club_id
        ).first() is not None
        if owned or same_club:
            return obj
        abort(403, "Not authorized to view this class")

    player = current_player()
    if player is not None and _student_enrolled(
        player, lesson.id if lesson else None, instance_id
    ):
        return obj
    # classes.join-requests rule 16 (PAD-131 × PAD-257): the one exception — a
    # rostered student may read an instance they may ask for, or hold a request
    # on. They still get the student view (rule 3); everyone else is refused.
    # PAD-352: only for a client that declares open spots. An undeclared client
    # (App Store 1.0/1.1.0) is treated like any student who isn't enrolled.
    # PAD-664: a client that declares `full-classes` may also open a full one (rule 16).
    from padel_app.utils.client_capabilities import FULL_CLASSES, OPEN_SPOTS, client_declares

    if player is not None and client_declares(OPEN_SPOTS):
        from padel_app.services.class_join_request_service import (
            student_may_view_open_occurrence,
            student_may_view_open_spot,
        )

        allow_full = client_declares(FULL_CLASSES)
        if not is_lesson:
            readable = student_may_view_open_spot(player, obj, allow_full=allow_full)
        else:
            # B-529: an occurrence never materialised is read as its series plus a date — the
            # calendar advertises those too, so the exception is asked of that one occurrence.
            readable = occurrence_date is not None and student_may_view_open_occurrence(
                player, obj, occurrence_date, allow_full=allow_full
            )
        if readable:
            return obj
    abort(403, "Not authorized to view this class")


def require_own_roster_relation(coach, player_id):
    """Load the caller's Association_CoachPlayer row for ``player_id`` (403 if none)."""
    if player_id in (None, ""):
        abort(400, "playerId is required")
    try:
        pid = int(player_id)
    except (TypeError, ValueError):
        abort(400, "playerId must be an integer")

    rel = Association_CoachPlayer.query.filter_by(
        coach_id=coach.id, player_id=pid
    ).first()
    if rel is None:
        abort(403, "Not authorized to modify this player")
    return rel


def require_accessible_exercises(coach, exercise_ids):
    """Assert every id in ``exercise_ids`` is in the caller's exercise library.

    "Accessible" is the same set `get_exercises_for_coach` returns — an
    `Association_CoachExercise` row for this coach in *either* role. `follower`
    is read access (training.exercises rule 7), and planning a shared drill into
    your own lesson is a read of that drill, so followers are allowed. Requiring
    `owner` here would break sharing, which is the whole point of the role.

    All-or-nothing: one unreachable id rejects the request, so a caller can
    never write a partial plan out of a mixed batch.
    """
    ids = set()
    for raw in exercise_ids or []:
        try:
            ids.add(int(raw))
        except (TypeError, ValueError):
            abort(400, "exerciseIds must be integers")

    if not ids:
        # Clearing a plan is a legitimate save, not an authorization failure.
        return []

    reachable = {
        rel.exercise_id
        for rel in Association_CoachExercise.query.filter(
            Association_CoachExercise.coach_id == coach.id,
            Association_CoachExercise.exercise_id.in_(ids),
        ).all()
    }
    # Fall back to direct ownership as well. `create_exercise_service` always
    # writes the owner association, so via the app the two agree — but an
    # exercise created through the generic admin CRUD has `owner_coach_id` and
    # no association row, and 403-ing a coach on their own drill would be a
    # regression this ticket has no business causing. Still closes the IDOR:
    # a foreign coach matches neither condition.
    if ids - reachable:
        reachable |= {
            ex.id
            for ex in Exercise.query.filter(
                Exercise.owner_coach_id == coach.id,
                Exercise.id.in_(ids - reachable),
            ).all()
        }
    # An id that does not exist at all lands here too — same 403, so the
    # response never reveals which foreign ids are real.
    if ids - reachable:
        abort(403, "Not authorized to plan one or more of these exercises")
    return sorted(ids)


def require_owned_training_target(coach, class_instance_data):
    """Resolve the class a training plan targets and assert the caller owns it.

    Mirrors the body shape `confirm_training_service` branches on: a
    materialized occurrence carries `parentClassId` and `originalId` is a
    LessonInstance; otherwise `originalId` is a Lesson that the service would
    materialize on demand for `date`.
    """
    data = class_instance_data or {}
    model_name = "LessonInstance" if "parentClassId" in data else "Lesson"
    return require_owned_class(
        coach, model_name, _required_int_id(data, "originalId")
    )


# -------------------------------------------------------------------
# SSE
# -------------------------------------------------------------------

#: messaging.sse-realtime rule 13 (PAD-277): how long a refused client is told
#: to wait, and the reconnection delay a plain EventSource adopts from the
#: stream's first chunk. Our own clients add exponential back-off with jitter.
SSE_RETRY_AFTER_SECONDS = 10
SSE_CLIENT_RETRY_MS = 10_000


@bp.route("/events")
@jwt_required(locations=["query_string"])
def events():
    from padel_app.config import DEFAULT_SSE_KEEPALIVE_SECONDS, sse_stream_limits

    # Read the identity HERE, in the request context — not inside the generator.
    # The generator body runs after this request context has popped, so
    # get_jwt_identity() there would raise. This id is what scopes the stream:
    # the queue is registered under it and only events addressed to this user
    # are delivered to it (messaging.sse-realtime rule 7, B-004).
    subscriber_id = int(get_jwt_identity())

    # Each connected client pins one gunicorn thread for the lifetime of the
    # stream (1 worker x 64 threads). The slot is taken HERE, before a byte is
    # streamed, so a full server answers at once instead of queueing the
    # request behind the streams that already hold every thread. Past the
    # per-user cap the user's oldest stream is evicted instead (PAD-277, rules
    # 11-13; baseline in the 2026-08-25 single-VM decision).
    # PAD-697 R6: the fallback is role-aware too (1000 in the events role), not the API's 40.
    default_total, default_per_user = sse_stream_limits()
    q, refused = try_subscribe(
        subscriber_id,
        max_total=current_app.config.get("SSE_MAX_STREAMS", default_total),
        max_per_user=current_app.config.get("SSE_MAX_STREAMS_PER_USER", default_per_user),
    )
    keepalive = current_app.config.get("SSE_KEEPALIVE_SECONDS", DEFAULT_SSE_KEEPALIVE_SECONDS)
    if q is None:
        current_app.logger.warning(
            "SSE stream refused: scope=%s user=%s open_streams=%s",
            refused,
            subscriber_id,
            stream_count(),
        )
        refusal = jsonify({"error": "SSE_CAPACITY", "scope": refused})
        refusal.status_code = 503
        refusal.headers["Retry-After"] = str(SSE_RETRY_AFTER_SECONDS)
        return refusal

    def stream():
        # A disconnect is only detected when a write fails, so q.get() must
        # time out and emit a keep-alive: otherwise a closed tab whose queue
        # never receives an event leaks its thread forever and the worker pool
        # eventually starves (prod outage 2026-06-10/11).
        try:
            # First chunk at once (rule 14): it flushes the headers, so the
            # client can tell an accepted stream from a stalled one, and sets
            # the reconnection delay of any plain EventSource.
            yield f"retry: {SSE_CLIENT_RETRY_MS}\n: connected\n\n"
            while True:
                try:
                    event = q.get(timeout=keepalive)
                except queue.Empty:
                    yield ": keep-alive\n\n"
                    continue
                if event is STOP:
                    # Evicted by a newer stream of the same user (rule 12).
                    yield ": evicted\n\n"
                    return
                yield f"data: {json.dumps(event)}\n\n"
        finally:
            unsubscribe(subscriber_id, q)

    response = Response(
        stream(),
        mimetype="text/event-stream",
        headers={"X-Accel-Buffering": "no", "Cache-Control": "no-cache"},
    )
    # The slot was taken in the request, so it must also be released when the
    # server closes the response — including a client that hung up before the
    # generator ever started, which the generator's own `finally` cannot see.
    # `unsubscribe` is idempotent, so both paths running is harmless.
    response.call_on_close(lambda: unsubscribe(subscriber_id, q))
    return response


# -------------------------------------------------------------------
# READ
# -------------------------------------------------------------------

@bp.get("/messages/unread_count")
@jwt_required()
def unread_total():
    user_id = int(get_jwt_identity())
    return jsonify({"unreadCount": get_unread_count(user_id)})


@bp.get("/calendar")
@jwt_required()
def calendar():
    start = request.args.get("from")
    end = request.args.get("to")

    if not start or not end:
        abort(400, "from and to are required")

    user = current_user()
    coach = current_coach()
    player = current_player()

    range_start = parser.isoparse(start).astimezone(timezone.utc)
    range_end = parser.isoparse(end).astimezone(timezone.utc)

    if coach is not None:
        lessons = load_lessons_for_coach(coach.id, range_start, range_end)
        instances_by_key = load_lesson_instances_for_coach(coach.id, range_start, range_end)
    elif player is not None:
        lessons = load_lessons_for_player(player.id, range_start, range_end)
        instances_by_key = load_lesson_instances_for_player(player.id, range_start, range_end)
        # PAD-130: classes the student could ask to join, flagged `openSpot`.
        # PAD-352 (eligibility.open-spot-visibility rule 12): only for a client
        # that declares it understands them. App Store 1.0/1.1.0 would draw an
        # open spot as the student's own booking.
        from padel_app.utils.client_capabilities import (
            FULL_CLASSES,
            OPEN_SPOTS,
            STUDENT_RELATIONS,
            client_declares,
        )

        # PAD-664 (eligibility.open-spot-visibility rule 1a): the full ones too, for a client
        # that declares it — a full class the student waits for stays `waiting` (dedup below).
        open_spots = (
            load_open_spot_events_for_player(
                player.id, range_start, range_end, include_full=client_declares(FULL_CLASSES)
            )
            if client_declares(OPEN_SPOTS)
            else []
        )
        # PAD-611 (calendar.view rule 22): invited and waiting occurrences, only for a client that
        # declares it understands them — App Store 1.3.0 would draw them as bookings. They take
        # precedence over an open spot for the same occurrence.
        relation_events = (
            load_relation_events_for_player(player.id, range_start, range_end)
            if client_declares(STUDENT_RELATIONS)
            else []
        )
        if relation_events:
            taken = {e["id"] for e in relation_events}
            open_spots = [e for e in open_spots if e["id"] not in taken] + relation_events
    else:
        abort(403, "User has no coach or player profile")

    lesson_events = build_lesson_events(lessons, instances_by_key, range_start, range_end)
    if player is not None and coach is None:
        annotate_own_relations(lesson_events, player.id)  # PAD-611: harmless to an old client
    blocks = load_calendar_blocks_for_user(user.id, range_start, range_end)
    block_events = build_block_events(blocks, range_start, range_end)

    return jsonify(lesson_events + block_events + (open_spots if player is not None and coach is None else []))


@bp.get("/lesson_instance/<int:instance_id>")
@jwt_required()
def lesson_instance_detail(instance_id):
    instance = LessonInstance.query.get_or_404(instance_id)
    require_readable_class("lessoninstance", instance)  # PAD-257

    presence_query = Presence.query.filter_by(lesson_instance_id=instance.id)
    # Role-based visibility (PAD-36): a student only sees their own presence.
    if current_coach() is None:
        player = current_player()
        if player is None:
            abort(403, "Not authorized to view this class")
        presence_query = presence_query.filter_by(player_id=player.id)
    presences = presence_query.all()

    return jsonify({
        "lessonInstance": serialize_lesson_instance(instance),
        "presences": serialize_presences(presences),
    })


# auth.activate (PAD-254, B-034): no JWT — the secret is in the link. Both
# routes 404 without the account's token; the service layer holds the guard.

@bp.get("/register/user/<user_id>")
def get_user_for_registration(user_id):
    from padel_app.services.user_service import registration_lookup_service

    return jsonify(registration_lookup_service(user_id, request.args.get("token")))


@bp.post("/activate/user/<user_id>")
def activate_user(user_id):
    data = request.get_json(silent=True) or {}
    token = data.pop("token", None)
    # PAD-389: a blank name/username, a missing username on a placeholder, or no
    # password raises NotNullableFieldError before any write; the blueprint answers 400.
    from padel_app.services.registration_service import RegistrationError

    try:
        activate_user_service(user_id, data, token=token)
    except RegistrationError as exc:
        # auth.activate rule 13 (PAD-457): the birth-date refusals answer as sign-up's do.
        return jsonify({"error": exc.message, "field": exc.field, "code": exc.code}), exc.status
    return jsonify(success=True)


@bp.get("/dashboard")
@jwt_required()
def dashboard():
    user = current_user()
    coach = current_coach()
    player = current_player()

    payload = build_dashboard_payload(user=user, coach=coach, player=player)
    return jsonify(payload)


@bp.get("/conversations")
@jwt_required()
def get_conversations():
    user = current_user()
    if not user.id:
        abort(400, "user_id is required")

    page = request.args.get("page", default=1, type=int)
    limit = min(request.args.get("limit", default=20, type=int), 50)
    # messaging.conversations rule 17 (PAD-648): "Não lidas"; any other value is the full list.
    unread = request.args.get("unread") in ("1", "true")
    result = get_user_conversations(user, page=page, limit=limit, unread=unread)
    return jsonify({
        # PAD-204: the whole page at once. Serializing conversation by
        # conversation meant a lazy load of every thread's messages
        # (messaging.conversations rule 12).
        "conversations": serialize_conversations(result["conversations"], user.id),
        "hasMore": result["has_more"],
    })


@bp.get("/conversation/<int:conversation_id>")
@jwt_required()
def conversation_detail(conversation_id):
    user = current_user()

    # PAD-208 / messaging.conversation-detail rule 1. `limit` absent is the
    # deprecated unpaged branch: TestFlight build 8 is installed in the field and
    # sends no paging arguments, and truncating its threads to a page it cannot
    # scroll past would be worse than the slow load it has today.
    limit = request.args.get("limit", type=int)
    before = request.args.get("before", type=int)

    conversation = get_conversation_for_detail(
        conversation_id, with_messages=limit is None
    )
    is_participant = any(p.user_id == user.id for p in conversation.participants)
    if not is_participant:
        abort(403, "Not a participant of this conversation")

    if limit is None:
        return jsonify(serialize_conversation_detail(conversation, user.id))

    messages, has_more = conversation_messages_page(
        conversation_id, limit=limit, before=before
    )
    return jsonify(
        serialize_conversation_detail(
            conversation, user.id, messages=messages, has_more=has_more
        )
    )


@bp.post("/conversation/<int:conversation_id>/read")
@jwt_required()
def mark_conversation_read(conversation_id):
    user = current_user()
    mark_conversation_read_service(conversation_id, user)
    return "", 204


@bp.get("/coach")
@jwt_required()
def coach_detail():
    coach = require_coach()
    club = coach.current_club
    return jsonify({
        "id": coach.id,
        "user": serialize_user(coach.user),
        "club": {"id": club.id, "name": club.name} if club else None,
    })


@bp.get("/players")
@jwt_required()
def get_players():
    coach = require_coach()
    club = require_club()
    player_list = get_players_list(coach, club)

    return jsonify([
        {
            "id": p.id,
            "userId": p.user_id,
            "name": p.user.name,
            "email": p.user.email,
            "phone": p.user.phone,
        }
        for p in player_list
    ])


@bp.get("/users")
@jwt_required()
def get_users():
    # PAD-500 / B-268: this used to list every active user to any signed-in caller. No
    # current screen or installed build calls it, but the route stays so an unknown old
    # caller gets a list, never an error: exactly the caller's messageable set, the same
    # one the picker uses (messaging.conversations rule 7).
    users = get_messageable_users_service(current_user())
    # messaging.conversations rule 15 (PAD-227): public shape, never contact details.
    return jsonify([serialize_user_public(u) for u in users])


@bp.post("/profile-reminder")
@jwt_required()
def profile_reminder():
    """dashboard.profile-completeness rule 6 (PAD-490): a student reminds one of their coaches,
    once per club day, while their link to that coach is incomplete."""
    from padel_app.serializers.message import serialize_message
    from padel_app.services.profile_completeness_service import send_profile_reminder

    player = current_player()
    if player is None:
        abort(403, "Only a student can send a profile reminder")
    data = request.get_json(silent=True) or {}
    coach_id = data.get("coachId")
    if isinstance(coach_id, bool) or not isinstance(coach_id, (int, str)) or not str(coach_id).isdigit():
        abort(400, "coachId is required")
    msg = send_profile_reminder(player=player, coach_id=int(coach_id))
    return jsonify({"ok": True, "message": serialize_message(msg, None)})


@bp.get("/messageable-users")
@jwt_required()
def get_messageable_users():
    user = current_user()
    users = get_messageable_users_service(user)
    # messaging.conversations rule 15 (PAD-227): public shape, never contact details.
    return jsonify([serialize_user_public(u) for u in users])


@bp.post("/users/<int:user_id>/block")
@jwt_required()
def block_user(user_id):
    user = current_user()
    block_user_service(user.id, user_id)
    return jsonify({"ok": True})


@bp.delete("/users/<int:user_id>/block")
@jwt_required()
def unblock_user(user_id):
    user = current_user()
    unblock_user_service(user.id, user_id)
    return jsonify({"ok": True})


@bp.get("/blocked-users")
@jwt_required()
def get_blocked_users():
    user = current_user()
    blocked = get_blocked_users_service(user.id)
    return jsonify([{"id": u.id, "name": u.name} for u in blocked])


@bp.post("/messages/<int:message_id>/report")
@jwt_required()
def report_message(message_id):
    user = current_user()
    data = request.get_json(silent=True) or {}
    report_message_service(user.id, message_id, data.get("reason"))
    return jsonify({"ok": True}), 201


@bp.post("/messages/<int:message_id>/whatsapp-opened")
@jwt_required()
def whatsapp_opened(message_id):
    """messaging.whatsapp-handoff rule 9 (PAD-972): the coach opened WhatsApp from this message. One record per
    message, the latest opening (criterion 19); only a coach of the conversation's student may record it."""
    from padel_app.services.whatsapp_handoff import record_whatsapp_opened, serialize_opening

    return jsonify(serialize_opening(record_whatsapp_opened(current_user(), message_id)))


@bp.get("/public-web-origin")
def public_web_origin_route():
    """PAD-595 (players.join-token rule 3, players.invite-completion, clubs.coach-invitation,
    auth.activate): the one origin every shareable link and QR code is built on — this
    environment's `PUBLIC_WEB_ORIGIN` (levapp.app on prod, staging.levapp.app on staging), never
    the address the coach happens to be browsing from (an old domain keeps serving the app).
    Public: it is the same value every e-mail already prints. `null` when unset, and the client
    falls back to its own origin — so rolling back is changing the variable."""
    origin = (current_app.config.get("PUBLIC_WEB_ORIGIN") or "").rstrip("/")
    return jsonify({"webOrigin": origin or None})


@bp.get("/coach_players")
@jwt_required()
def coach_players():
    coach = require_coach()
    coach = Coach.query.get_or_404(coach.id)
    return jsonify(get_coach_players_list(coach))


@bp.before_app_request
def _e2e_stall_gate():
    """client.pull-to-refresh rule 6 (PAD-786): the E2E stall switch, app-wide; inert unless armed
    under E2E_DEBUG_ENDPOINTS. Registered here, beside the switch's endpoints, not in the app
    factory."""
    from padel_app.utils import e2e_stall

    e2e_stall.gate()


@bp.post("/debug/stall")
@jwt_required()
def debug_stall_arm():
    """client.pull-to-refresh rule 6 (PAD-786): E2E only, 404 unless E2E_DEBUG_ENDPOINTS is on.
    `{"path": "/api/app/…", "seconds": n}` holds every request under `path` for `n` seconds
    (at most 120) until `DELETE`. Like every debug route it takes a JWT as well as the flag."""
    if not debug_endpoints_enabled():
        abort(404)
    from padel_app.utils import e2e_stall

    data = request.get_json(silent=True) or {}
    path = data.get("path")
    if not isinstance(path, str) or not path.startswith("/api/"):
        return jsonify({"error": "PATH_REQUIRED"}), 400
    try:
        seconds = float(data.get("seconds", 60))
    except (TypeError, ValueError):
        return jsonify({"error": "SECONDS_INVALID"}), 400
    return jsonify(e2e_stall.arm(path, seconds)), 200


@bp.delete("/debug/stall")
@jwt_required()
def debug_stall_disarm():
    """Rule 6: lifts the stall. 404 unless E2E_DEBUG_ENDPOINTS is on; takes a JWT."""
    if not debug_endpoints_enabled():
        abort(404)
    from padel_app.utils import e2e_stall

    e2e_stall.disarm()
    return jsonify({"stalled": None}), 200


@bp.post("/debug/ended-classes")
@jwt_required()
def debug_ended_classes_create():
    """attendance.validation rule 30 (PAD-829): E2E only, 404 unless E2E_DEBUG_ENDPOINTS is on.
    `{"count": n, "weeksAgo": w}` gives the calling coach `n` ended classes (at most 30) on the
    day `w` weeks ago (1 to 8), every roster player on them confirmed, so each is ready to
    validate and the validate list is long enough to drag (flow 323). Answers their instance ids
    in start order. `durationMinutes` (PAD-837, optional, 30 by default, 5 to 180) is each class's
    length, for the hours columns' evidence. Like every debug route it takes a JWT as well as the
    flag."""
    if not debug_endpoints_enabled():
        abort(404)
    coach = require_coach()
    from padel_app.utils import e2e_fixtures

    data = request.get_json(silent=True) or {}
    try:
        count = int(data.get("count", 10))
        weeks_ago = int(data.get("weeksAgo", 1))
        minutes = int(data.get("durationMinutes", e2e_fixtures.CLASS_MINUTES))
    except (TypeError, ValueError):
        return jsonify({"error": "COUNT_INVALID"}), 400
    if not 1 <= count <= e2e_fixtures.MAX_ENDED_CLASSES:
        return jsonify({"error": "COUNT_INVALID"}), 400
    if not 1 <= weeks_ago <= e2e_fixtures.MAX_WEEKS_AGO:
        return jsonify({"error": "WEEKS_AGO_INVALID"}), 400
    if not 5 <= minutes <= e2e_fixtures.MAX_CLASS_MINUTES:
        return jsonify({"error": "DURATION_INVALID"}), 400
    return (
        jsonify(e2e_fixtures.create_ended_classes(coach, count=count, weeks_ago=weeks_ago, minutes=minutes)),
        200,
    )


@bp.delete("/debug/ended-classes")
@jwt_required()
def debug_ended_classes_delete():
    """Rule 30: removes the classes the POST created for this coach. 404 unless
    E2E_DEBUG_ENDPOINTS is on; takes a JWT."""
    if not debug_endpoints_enabled():
        abort(404)
    coach = require_coach()
    from padel_app.utils import e2e_fixtures

    return jsonify(e2e_fixtures.delete_ended_classes(coach)), 200


@bp.get("/coach_players_paginated")
@jwt_required()
def coach_players_paginated():
    coach = require_coach()
    coach = Coach.query.get_or_404(coach.id)

    page = request.args.get("page", default=1, type=int)
    per_page = request.args.get("per_page", default=25, type=int)
    search = request.args.get("search", default=None, type=str)
    sort_by = request.args.get("sort_by", default="name", type=str)
    sort_dir = request.args.get("sort_dir", default="asc", type=str)
    missing_level = request.args.get("missing_level", default="", type=str) == "true"
    missing_side = request.args.get("missing_side", default="", type=str) == "true"
    incomplete = request.args.get("incomplete", default="", type=str) == "true"
    pending = request.args.get("pending", default="", type=str) == "true"

    page = max(1, page or 1)
    per_page = max(1, min(100, per_page or 25))
    if search:
        search = search.strip() or None
    if sort_by not in ("name", "level"):
        sort_by = "name"
    if sort_dir not in ("asc", "desc"):
        sort_dir = "asc"

    result = get_coach_players_paginated(
        coach, page=page, per_page=per_page, search=search,
        sort_by=sort_by, sort_dir=sort_dir,
        missing_level=missing_level, missing_side=missing_side, incomplete=incomplete,
        pending=pending,
    )
    return jsonify(result)


@bp.get("/coach-requests")
@jwt_required()
def coach_requests():
    """classes.coach-requests-table (PAD-795): the coach's private and academy requests, one page."""
    from padel_app.services import coach_request_service

    coach = require_coach()
    try:
        return jsonify(coach_request_service.list_for_coach(coach, request.args))
    except coach_request_service.InvalidFilter as exc:
        return jsonify({"code": "invalid_filter", "field": exc.field}), 400


@bp.get("/coach_levels")
@jwt_required()
def get_coach_levels():
    coach = require_coach()
    # levels rule 10 (PAD-522, B-364): the canonical ladder, strongest first. The
    # relationship is unordered, so a reordered ladder came back in insertion order
    # and every level picker (profile editor, add/edit sheets, web and iOS) showed it.
    from padel_app.services.level_ladder import sort_ladder

    return jsonify([serialize_coach_level(l) for l in sort_ladder(coach.levels)])


@bp.get("/seasons")
@jwt_required()
def get_seasons():
    """calendar.seasons rule 8 — LEGACY read shape for mobile build 14: `[]` or
    one entry for the current-or-upcoming occurrence. Remove with the next
    TestFlight build."""
    coach = require_coach()
    return jsonify(legacy_season_list(coach))


@bp.get("/season")
@jwt_required()
def get_season():
    """calendar.seasons rule 5 — the coach's single recurring definition, or null."""
    coach = require_coach()
    return jsonify(serialize_definition(coach.season))


@bp.put("/season")
@jwt_required()
def put_season():
    """calendar.seasons rule 6 — create or replace the definition, then re-cap
    every class that recurs until season end."""
    coach = require_coach()
    data = request.get_json(silent=True) or {}
    from padel_app.sql_db import db

    try:
        definition = save_definition(coach, data)
    except InvalidSeasonError as exc:
        db.session.rollback()
        return jsonify({"error": str(exc), "code": exc.code}), 400
    return jsonify(serialize_definition(definition))


@bp.delete("/season")
@jwt_required()
def delete_season_route():
    """calendar.seasons rule 7 — remove the definition; snapshotted ends stay."""
    delete_definition(require_coach())
    return "", 204


# PAD-92: `GET /lessons` and `GET /calendar_block` used to dump EVERY lesson and
# EVERY calendar block in the database to an anonymous caller. Nothing in the web
# app, the mobile app, the issue bot, the Playwright specs or the seed scripts
# referenced them, so they are removed rather than guarded — the scoped
# equivalents (`/calendar`, `/lesson_instances`, `/calendar_block/<id>`) already
# cover every real use case.


@bp.get("/evaluation_categories")
@jwt_required()
def evaluation_categories():
    coach = require_coach()
    # evaluations.legacy-client-contract (R-047, PAD-363): App Store 1.0/1.1.0
    # post a score — a midpoint, when unrated — for every category listed here. So
    # this endpoint lists the coach's active LEGACY categories only, whatever
    # headers the client sends; competencies are served by their own endpoints.
    return jsonify([
        ec.frontend_dict() for ec in coach.evaluation_categories if ec.is_legacy and ec.is_active
    ])


@bp.get("/lesson_instances")
@jwt_required()
def get_lesson_instances():
    start = request.args.get("from")
    end = request.args.get("to")
    coach = current_coach()

    if not coach:
        abort(403, "User is not a coach")

    if not start or not end:
        abort(400, "from and to are required")

    # B-192 (players.profile rule 5): every "Add to classes" picker — web, iOS and the
    # App Store builds already installed — sends the week as date-only bounds,
    # `to=<Sunday>`, meaning "through Sunday". Parsed as-is that is Sunday 00:00, which
    # left out every class on the week's Sunday. A date-only `to` is the end of that
    # day, as the calendar's clients send it (`…T23:59:59`); a full timestamp is kept.
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", end):
        end = f"{end}T23:59:59.999999"

    range_start = parser.isoparse(start).astimezone(timezone.utc)
    range_end = parser.isoparse(end).astimezone(timezone.utc)

    return get_lesson_instances_in_range(coach, range_start, range_end)


@bp.get("/lesson_instance/<int:instance_id>/presences")
@jwt_required()
def lesson_instance_presences(instance_id):
    instance = LessonInstance.query.get_or_404(instance_id)
    require_readable_class("lessoninstance", instance)  # PAD-257
    # PAD-591 (attendance.presence rule 10): the roster order and the serialized rows read each
    # presence's player and the player's user — loaded in one pass each, not per row.
    from sqlalchemy.orm import joinedload

    presence_query = (
        Presence.query
        .options(joinedload(Presence.player).joinedload(Player.user))
        .filter_by(lesson_instance_id=instance_id)
    )
    # Role-based visibility (PAD-36): a student only sees their own presence.
    if current_coach() is None:
        player = current_player()
        if player is None:
            abort(403, "Not authorized to view this class")
        presence_query = presence_query.filter_by(player_id=player.id)
    presences = presence_query.all()  # serialize_presences puts them in roster order (rule 12)
    return jsonify(serialize_presences(presences))


@bp.put("/class_instance/presences/side")
@jwt_required()
def class_instance_presence_side():
    """classes.instance-enrollment rule 13 (PAD-551): the coach sets or clears a player's side in
    one occurrence — ``{"classInstance": {...}, "playerId": …, "side": "left" | "right" | null}``,
    the occurrence addressed as attendance-confirm addresses it. A virtual occurrence is
    materialised only here, when a side is actually set, and never once it has ended."""
    from dateutil import parser as _dtparser

    from padel_app.services.lesson_service import get_or_materialize_instance
    from padel_app.services.presence_side_service import (
        SIDES,
        PresenceSideError,
        occurrence_side_editable,
        set_presence_side,
    )

    data = request.get_json(silent=True) or {}
    side = data.get("side", "missing")
    if side is not None and side not in SIDES:
        return jsonify({"error": "INVALID_SIDE", "code": "INVALID_SIDE"}), 400
    coach = require_coach()
    ci = data.get("classInstance") or {}
    event_id = str(ci.get("id") or "")
    if event_id.startswith("lessoninstance-"):
        is_instance = True
    elif event_id.startswith("lesson-"):
        is_instance = False
    else:
        is_instance = bool(ci.get("parentClassId"))
    target = require_owned_class(coach, "lessoninstance" if is_instance else "lesson", ci.get("originalId"))
    player_id = data.get("playerId")
    lesson_id = target.lesson_id if is_instance else target.id
    if not _player_in_class(player_id, lesson_id, target.id if is_instance else None):
        return jsonify({"error": "NO_PRESENCE", "code": "NO_PRESENCE"}), 404
    if is_instance:
        instance = target
    else:
        try:
            occurrence_date = _dtparser.isoparse(str(ci.get("date"))).date()
        except (TypeError, ValueError):
            abort(400, "classInstance.date must be an ISO date")
        if not occurrence_side_editable(target, occurrence_date):
            return jsonify({"error": "OCCURRENCE_ENDED", "code": "OCCURRENCE_ENDED"}), 409
        instance = get_or_materialize_instance(target, occurrence_date)
    try:
        presence = set_presence_side(coach, instance, int(player_id), side)
    except PresenceSideError as err:
        return jsonify({"error": err.code, "code": err.code}), err.status
    return jsonify(serialize_presences([presence])[0])


@bp.get("/calendar_event")
@jwt_required()
def calendar_event():
    event_types = {
        "lesson": Lesson,
        "lesson_instance": LessonInstance,
        "calendar_block": CalendarBlock,
    }
    model = request.args.get("model")
    id = request.args.get("original_id")

    if not model:
        abort(400, "model is required")
    if model not in event_types:
        abort(400, "Unsupported model")

    current_event = event_types[model].query.get_or_404(id)

    # PAD-92: this route used to hand any calendar row to any caller, by id.
    # A coach may read their own lessons/instances; a student may read the ones
    # they are enrolled in; calendar blocks belong to a single user.
    coach = current_coach()
    player = current_player()

    if model == "calendar_block":
        if current_event.user_id != current_user().id:
            abort(403, "Not authorized to view this calendar event")
    elif model == "lesson":
        allowed = coach_owns_lesson(coach, current_event) if coach else False
        if not allowed and player is not None:
            allowed = any(
                rel.player_id == player.id for rel in current_event.players_relations
            )
        if not allowed:
            abort(403, "Not authorized to view this calendar event")
    else:  # lesson_instance
        allowed = coach_owns_instance(coach, current_event) if coach else False
        if not allowed and player is not None:
            allowed = player.id in current_event.enrolled_player_ids  # PAD-259
        if not allowed:
            abort(403, "Not authorized to view this calendar event")

    return jsonify(serialize_calendar_event(current_event))


@bp.post("/class_instance")
@jwt_required()
def class_instance():
    event_types = {
        "lesson": Lesson,
        "lessoninstance": LessonInstance,
    }
    model = request.args.get("model").lower()
    id = request.args.get("id")

    if not model:
        abort(400, "model is required")

    # PAD-591 (calendar.event-detail rule 21): the roster is loaded with its players and their
    # users in one pass each, so a class of 12 costs the statements of a class of 3.
    from sqlalchemy.orm import joinedload, selectinload

    roster_options = {
        "lesson": selectinload(Lesson.players_relations)
        .selectinload(Association_PlayerLesson.player)
        .joinedload(Player.user),
        "lessoninstance": selectinload(LessonInstance.presences)
        .selectinload(Presence.player)
        .joinedload(Player.user),
    }
    current_class = event_types[model].query.options(roster_options[model]).filter_by(id=id).first_or_404()

    occurrence_date = None
    if model == "lesson":
        date_str = request.args.get("date")
        if date_str:
            try:
                event_date = parser.isoparse(date_str).date()
            except (TypeError, ValueError):
                abort(400, "date must be an ISO date")

            instance = (
                LessonInstance.query
                .options(roster_options["lessoninstance"])
                .filter_by(
                    lesson_id=current_class.id,
                    original_lesson_occurence_date=event_date,
                )
                .first()
            )
            if instance is not None:
                current_class = instance
            else:
                # attendance.confirm rule 20: a virtual occurrence still gets its
                # cancel/decline windows, computed for this date.
                occurrence_date = event_date

    # PAD-257: owner / club colleague / enrolled student only, before any
    # payload is built. `model` may have resolved to an instance above.
    require_readable_class(
        "lessoninstance" if isinstance(current_class, LessonInstance) else "lesson",
        current_class,
        occurrence_date=occurrence_date,  # B-529: a virtual occurrence's own date
    )

    # Role-based visibility (PAD-36): coaches get the full payload; students
    # only ever see their own participation, presence and notifications.
    viewer_player_id = None
    if current_coach() is None:
        player = current_player()
        if player is None:
            abort(403, "Not authorized to view this class")
        viewer_player_id = player.id

    return jsonify(
        serialize_class_instance(
            current_class, viewer_player_id=viewer_player_id, occurrence_date=occurrence_date
        )
    )


@bp.get("/player_profile/<int:player_id>")
@jwt_required()
def player_profile(player_id):
    coach = require_coach()
    return jsonify(get_player_profile(coach, player_id))


def _resolve_attendance_subject(raw_player_id):
    """Authorize `/attendance_history` and return the player whose data to read.

    Spec `attendance.history` rule 3. The page has two entry points — a student
    reading their own history and a coach reading a roster player's — so the
    guard lives HERE, on the data endpoint, not on the frontend route. PAD-88 and
    PAD-115 are the precedent: a `RoleRoute` in the SPA is UX, not authorization.

    Resolution order matters. The SELF case is checked first so a user who holds
    both a player and a coach profile is never 403'd on their own data — the
    coach-first ordering used elsewhere in this blueprint would do exactly that.
    """
    player = current_player()

    if raw_player_id in (None, ""):
        if player is None:
            abort(403, "Not authorized to view this attendance history")
        return player

    try:
        target_id = int(raw_player_id)
    except (TypeError, ValueError):
        abort(400, "playerId must be an integer")

    # 1. Own data.
    if player is not None and player.id == target_id:
        return player

    # 2. A coach may read any player on their own roster, and nobody else's.
    coach = current_coach()
    if coach is not None:
        require_own_roster_relation(coach, target_id)
        return Player.query.get_or_404(target_id)

    abort(403, "Not authorized to view this attendance history")


def _parse_attendance_bound(raw, *, end_of_day):
    """Parse a `from`/`to` query param; a bare date means the whole day."""
    parsed = parser.isoparse(raw)
    if len(raw.strip()) <= 10 and end_of_day:
        parsed = parsed.replace(hour=23, minute=59, second=59)
    return parsed


@bp.get("/attendance_history")
@jwt_required()
def attendance_history():
    """Attended-class history for one player (PAD-114).

    Query params: `playerId` (defaults to the caller), `from`/`to` (ISO-8601,
    default = current month) and an optional `granularity` pin. The response
    always echoes the granularity actually used so the chart labels its axis from
    the payload rather than re-deriving the rule client-side.
    """
    subject = _resolve_attendance_subject(request.args.get("playerId"))

    raw_from = request.args.get("from")
    raw_to = request.args.get("to")
    if raw_from and raw_to:
        try:
            range_start = _parse_attendance_bound(raw_from, end_of_day=False)
            range_end = _parse_attendance_bound(raw_to, end_of_day=True)
        except (ValueError, OverflowError):
            abort(400, "from/to must be ISO-8601 datetimes")
    else:
        range_start, range_end = default_attendance_range()

    payload = build_attendance_history(
        player_id=subject.id,
        range_start=range_start,
        range_end=range_end,
        granularity=request.args.get("granularity"),
    )
    payload["playerName"] = subject.user.name if subject.user else None
    return jsonify(payload)


@bp.get("/absence_history")
@jwt_required()
def absence_history():
    """Missed-class history for one player (PAD-141, spec `attendance.absences`).

    The counterpart of `/attendance_history`: identical query params, identical
    payload shape, identical authorization. It deliberately shares
    `_resolve_attendance_subject` and `_parse_attendance_bound` rather than
    reimplementing them — the 401/200/403/403 matrix PAD-114 pinned is the
    contract here too, and a parallel copy is how the two would drift.

    Sessions additionally carry `justification`, which labels each row
    justified/unjustified without narrowing the set (spec rule 3).
    """
    subject = _resolve_attendance_subject(request.args.get("playerId"))

    raw_from = request.args.get("from")
    raw_to = request.args.get("to")
    if raw_from and raw_to:
        try:
            range_start = _parse_attendance_bound(raw_from, end_of_day=False)
            range_end = _parse_attendance_bound(raw_to, end_of_day=True)
        except (ValueError, OverflowError):
            abort(400, "from/to must be ISO-8601 datetimes")
    else:
        range_start, range_end = default_attendance_range()

    payload = build_absence_history(
        player_id=subject.id,
        range_start=range_start,
        range_end=range_end,
        granularity=request.args.get("granularity"),
    )
    payload["playerName"] = subject.user.name if subject.user else None
    return jsonify(payload)


def _presence_overview_range():
    """Shared `from`/`to` parsing for the three Presences-tab reads (PAD-140).

    Falls back to the trailing-90-day default when either bound is missing, so a
    caller can omit both and still get a sensible window. Distinct from
    `/attendance_history` and `/absence_history`, which default to the current
    month — this tab is roster-wide and a single month is often too sparse to
    read a trend from.
    """
    raw_from = request.args.get("from")
    raw_to = request.args.get("to")
    if raw_from and raw_to:
        try:
            return (
                _parse_attendance_bound(raw_from, end_of_day=False),
                _parse_attendance_bound(raw_to, end_of_day=True),
            )
        except (ValueError, OverflowError):
            abort(400, "from/to must be ISO-8601 datetimes")
    return default_overview_range()


@bp.get("/presence_stats")
@jwt_required()
def presence_stats():
    """Per-player presence metrics across the calling coach's roster (PAD-140).

    Coach-only, and roster-wide rather than class-scoped — so there is no class
    id to own-check here; the service scopes every row to this coach through
    `Association_CoachLesson`. `classes.detail-visibility` keeps this off-limits
    to students: it exposes every roster player's attendance to the caller.
    """
    coach = require_coach()
    range_start, range_end = _presence_overview_range()
    return jsonify(
        build_presence_stats(
            coach_id=coach.id,
            range_start=range_start,
            range_end=range_end,
        )
    )


@bp.get("/presence_trend")
@jwt_required()
def presence_trend():
    """Roster-wide attended-class counts over time (PAD-140).

    Echoes the granularity actually used, exactly as `/attendance_history` does,
    so the chart labels its axis from the payload instead of re-deriving the rule.
    """
    coach = require_coach()
    range_start, range_end = _presence_overview_range()
    # PAD-192: `playerIds=1,2,3` narrows the series to the table's filtered
    # players. Absent = whole roster; present-but-empty = nobody (all zeros).
    raw_ids = request.args.get("playerIds")
    player_ids = None
    if raw_ids is not None:
        try:
            player_ids = [int(part) for part in raw_ids.split(",") if part.strip()]
        except ValueError:
            abort(400, "playerIds must be a comma-separated list of integers")
    return jsonify(
        build_presence_trend(
            coach_id=coach.id,
            range_start=range_start,
            range_end=range_end,
            granularity=request.args.get("granularity"),
            player_ids=player_ids,
        )
    )


@bp.get("/class_instances/pending_validation")
@jwt_required()
def class_instances_pending_validation():
    """Already-run classes split into pending vs validated (PAD-140).

    The listing behind the dashboard's `pending_validations` count, which today
    only exposes a number and a deep link.
    """
    coach = require_coach()
    range_start, range_end = _presence_overview_range()
    return jsonify(
        list_pending_validation(
            coach_id=coach.id,
            range_start=range_start,
            range_end=range_end,
        )
    )


@bp.get("/class_instances/pending_validation/count")
@jwt_required()
def class_instances_pending_validation_count():
    """How many classes still need validating (PAD-190 / PAD-201; PAD-539).

    `attendance.validation` rule 18: ``pendingCount`` is the window's count (the week the tab
    shows, ``len(pending)`` of the listing by construction); ``pendingTotal`` is the coach's
    whole backlog, the number the dashboard card and the badge show (rule 23), so the tab's
    trigger and they show one number.
    """
    coach = require_coach()
    range_start, range_end = _presence_overview_range()
    return jsonify(
        {
            "from": range_start.isoformat(),
            "to": range_end.isoformat(),
            "pendingCount": count_pending_validation(
                coach_id=coach.id, range_start=range_start, range_end=range_end
            ),
            "pendingTotal": count_pending_validation_total(coach_id=coach.id),
        }
    )


@bp.get("/class_instances/pending_validation/badge")
@jwt_required()
def class_instances_pending_validation_badge():
    """The Presences badge (PAD-443, `attendance.validation` rule 23; PAD-539).

    The dashboard validation item's own derivation — the whole backlog, landing on the most
    recent week that has something pending — so the badge, the card and the tab's trigger show
    one number. ``count`` is 0 when nothing is pending.
    """
    from padel_app.helpers.dashboard.coach_home import validation_badge

    coach = require_coach()
    return jsonify(validation_badge(coach_id=coach.id, now=club_now_naive()))


@bp.post("/class_instance/<int:instance_id>/presences/unvalidate")
@jwt_required()
def class_instance_unvalidate(instance_id):
    """Reopen a validated class for editing (PAD-140).

    The one new write this feature needs. Marking attendance already stamps
    `validated=True` via `add_presences`; nothing anywhere sets it back, which
    is what the Undo action requires.
    """
    coach = require_coach()
    instance = require_owned_class(coach, "lessoninstance", instance_id)
    presences = unvalidate_instance(instance)
    return jsonify(
        {
            "lessonInstanceId": instance.id,
            "presences": serialize_presences(presences),
        }
    )


# -------------------------------------------------------------------
# CREATE
# -------------------------------------------------------------------

# PAD-92: the raw entity-creation routes below this line were removed.
#
#   POST /club, /user, /player, /coach, /coach_level, /lesson, /calendar_block
#
# All seven were unauthenticated thin wrappers around a create-service, letting
# an anonymous caller mint clubs, users, coaches and lessons at will. None of
# them had a caller in `apps/web`, `apps/mobile`, `packages/api`,
# `levelup_issue_bot`, the Playwright specs or `e2e/scripts/seed.py`; the real
# clients use the scoped routes (`/add_player`, `/incomplete_player`,
# `/add_coach_level`, `/add_class`, `/add_event`), which derive the owning coach
# from the JWT. Deleting them removes the attack surface entirely rather than
# guarding a route nobody uses.


@bp.post("/club")
@jwt_required()
def create_club():
    """clubs.crud — an approved coach creates a club and becomes its member.

    The PAD-92 sweep removed the unauthenticated generic ``POST /club``; this
    is the scoped replacement the club-onboarding screen (clubs.join-request
    rule 7) uses. The acting coach comes from the JWT.
    """
    from padel_app.models import Association_CoachClub, Club
    from padel_app.sql_db import db

    coach = require_coach()
    data = request.get_json(silent=True) or {}
    name = (data.get("name") or "").strip()
    if not name:
        return jsonify({"error": "name is required", "field": "name"}), 400
    club = Club(
        name=name,
        location=(data.get("location") or None),
        description=(data.get("description") or None),
    )
    db.session.add(club)
    db.session.flush()
    db.session.add(Association_CoachClub(coach_id=coach.id, club_id=club.id))
    db.session.commit()
    return jsonify({"id": club.id, "name": club.name, "location": club.location}), 201


# auth.coach-approval: the approving screen moved to the staff console (PAD-532,
# admin.approvals-and-users rules 10 and 11). `/api/app/admin/*` is gone (404), with no
# compatibility route; an old app shows its load-error state.


@bp.post("/message")
@jwt_required()
def create_message():
    data = request.get_json() or {}
    message = create_message_service(data, current_user().id)
    return jsonify(serialize_message(message, None)), 201


@bp.put("/message/<int:message_id>")
@jwt_required()
def edit_message(message_id):
    data = request.get_json() or {}
    edit_message_service(message_id, data.get("text"), current_user().id)
    return jsonify({"ok": True})


@bp.delete("/message/<int:message_id>")
@jwt_required()
def delete_message(message_id):
    delete_message_service(message_id, current_user().id)
    return jsonify({"ok": True})


@bp.post("/message/<int:message_id>/reaction")
@jwt_required()
def toggle_reaction(message_id):
    data = request.get_json() or {}
    toggle_reaction_service(message_id, data["emoji"], current_user().id)
    return jsonify({"ok": True})


#: PAD-237 / messaging.conversations rule 6: POST answers with the same paged
#: shape GET uses. This is the clients' first-page size
#: (`CONVERSATION_FIRST_PAGE_SIZE` in @levelup/hooks); a found conversation
#: with a long history must never come back whole.
CONVERSATION_FIRST_PAGE_SIZE = 30


@bp.post("/conversation")
@jwt_required()
def create_conversation():
    data = request.get_json() or {}
    conversation, creator_id = create_conversation_service(data, current_user())
    messages, has_more = conversation_messages_page(
        conversation.id, limit=CONVERSATION_FIRST_PAGE_SIZE, before=None
    )
    return (
        jsonify(
            serialize_conversation_detail(
                conversation, user_id=creator_id, messages=messages, has_more=has_more
            )
        ),
        201,
    )


@bp.post("/add_class")
@jwt_required()
def add_class():
    from padel_app.services.lesson_service import BusySameHourError, NoSeasonCoversDateError

    from padel_app.services.court_service import CourtNotInClubError

    data = request.get_json() or {}
    try:
        lesson = add_class_service(data, require_coach(), require_club())
    except BusySameHourError as e:
        # PAD-918 (instance-enrollment rule 15): nothing written; the clashes for the coach.
        return jsonify({"code": e.code, "message": str(e), "clashes": e.clashes}), 409
    except NoSeasonCoversDateError as e:
        # PAD-90: "recurs until season end" with no covering season is rejected
        # rather than creating an unbounded recurring class.
        return jsonify({"error": str(e), "code": e.code}), 400
    except CourtNotInClubError as e:
        # clubs.courts rule 6 (PAD-194); B-266: name the field.
        return jsonify({"error": str(e), "code": e.code, "fields": ["courtId"]}), 400
    return jsonify(serialize_calendar_event(lesson))


@bp.get("/class_instance/clone_template")
@jwt_required()
def class_clone_template():
    """The new-class form's prefill for "Clonar aula" (PAD-524, classes.clone).

    `?model&id&date` names the class as the calendar does. Coach-only, and only a class the
    coach may read. Both shells drop the answer into their ordinary create form; neither
    computes a field (rule 1).
    """
    from padel_app.services.lesson_service import clone_template, parse_event_target

    require_coach()
    kind, target, occ_date = parse_event_target(
        request.args.get("model"), request.args.get("id"), request.args.get("date")
    )
    require_readable_class(kind, target)
    if kind == "lessoninstance":
        lesson, instance = target.lesson, target
        occ_date = target.original_lesson_occurence_date or target.start_datetime.date()
    else:
        lesson, instance = target, None
    club = current_club()
    return jsonify(clone_template(lesson, occurrence_date=occ_date, instance=instance,
                                  club_id=getattr(club, "id", None)))


@bp.post("/add_event")
@jwt_required()
def add_event():
    data = request.get_json() or {}
    block = add_event_service(current_user().id, data)
    return jsonify(serialize_calendar_block(block)), 201


@bp.get("/calendar_block/<int:block_id>")
@jwt_required()
def get_calendar_block(block_id):
    block = CalendarBlock.query.filter_by(id=block_id, user_id=current_user().id).first_or_404()
    return jsonify(serialize_calendar_block(block))


def _rule24_give_back(user):
    """calendar.student-blockers rule 24 (the owner, 10 Dec 2026): after a student's block is deleted,
    shortened or moved (committed), each block mark no stored block covers any more is given back where the
    place is still free, silently. A failure is logged inside; the block change stands."""
    from padel_app.services.blocker_undo_service import after_block_change

    after_block_change(user)


@bp.put("/calendar_block/<int:block_id>")
@jwt_required()
def put_calendar_block(block_id):
    data = request.get_json() or {}
    user = current_user()
    # PAD-772 (rules 19-21): a student's own availability blocker opened from the calendar marks the
    # classes it newly covers once saved and answers them; any other block (a coach's, a break) answers
    # as before.
    row = CalendarBlock.query.filter_by(id=block_id, user_id=user.id).first()
    marks = row is not None and row.blocks_auto_invitations is True and current_player() is not None
    before = [block_snapshot(row)] if marks else []
    block = edit_event_service(block_id, user.id, data)
    body = serialize_calendar_block(block)
    if marks and block.blocks_auto_invitations:
        body["markedClasses"] = mark_saved(user, before, [block])
        body["coveredClasses"] = []  # rule 25: a build that still asks never asks
    if marks:
        _rule24_give_back(user)  # rule 24: what the edit no longer covers
    return jsonify(body)


@bp.post("/calendar_block/<int:block_id>/preview")
@jwt_required()
def preview_calendar_block(block_id):
    """calendar.student-blockers rule 27: what the `PUT` would mark now, written nowhere."""
    from padel_app.services.blocker_preview_service import preview_calendar_block as preview

    user = current_user()
    data = request.get_json() or {}
    return jsonify({"classesToMark": preview(user, block_id, data, is_student=current_player() is not None)})


@bp.delete("/calendar_block/<int:block_id>")
@jwt_required()
def delete_calendar_block(block_id):
    # PAD-160 / bug B-021: a DELETE has nothing to say for a non-recurring block,
    # so clients legitimately send no body. `request.get_json()` raises 415 on a
    # bodyless request (the `or {}` never runs), which killed the one-off delete.
    # `silent=True` makes the body optional, as it always was in intent.
    data = request.get_json(silent=True) or {}
    user = current_user()
    row = CalendarBlock.query.filter_by(id=block_id, user_id=user.id).first()
    was_blocker = row is not None and row.blocks_auto_invitations is True and current_player() is not None
    remove_block_service(block_id, user.id, data.get('occDate'), data.get('scope', 'all'))
    if was_blocker:
        _rule24_give_back(user)  # calendar.student-blockers rule 24: the places it took that are still free
    return "", 204


@bp.post("/reschedule_block/<int:block_id>")
@jwt_required()
def reschedule_block(block_id):
    data = request.get_json() or {}
    user = current_user()
    # PAD-772 (rules 19-20): the drag of a student's own blocker marks what it newly covers; the answer
    # stays 204 (the calendar re-reads its events).
    row = CalendarBlock.query.filter_by(id=block_id, user_id=user.id).first()
    marks = row is not None and row.blocks_auto_invitations is True and current_player() is not None
    before = block_snapshot(row) if marks else None
    rows = reschedule_block_service(block_id, user.id, data)
    if marks and rows:
        # A split row keeps the horizon of the row it came from (rule 19).
        mark_saved(user, [before], [block_snapshot(r, horizon_first=before.horizon_first) for r in rows])
    if marks:
        _rule24_give_back(user)  # rule 24: what the move no longer covers
    return "", 204


@bp.post("/reschedule_block/<int:block_id>/preview")
@jwt_required()
def preview_reschedule_block(block_id):
    """calendar.student-blockers rule 27: what the drag would mark now, written nowhere."""
    from padel_app.services.blocker_preview_service import preview_reschedule

    user = current_user()
    data = request.get_json() or {}
    return jsonify({"classesToMark": preview_reschedule(user, block_id, data, is_student=current_player() is not None)})


# -------------------------------------------------------------------
# Student availability blockers (PAD-28)
# Suppress AUTOMATIC class invitations during unavailable windows.
# Student-scoped: only users with a player profile may manage these.
# -------------------------------------------------------------------

def _require_student():
    user = current_user()
    if not user.player:
        abort(403, "Availability blockers are only available to students")
    return user


@bp.get("/availability_blockers")
@jwt_required()
def get_availability_blockers():
    user = _require_student()
    blocks = list_student_blockers(user.id)
    return jsonify([serialize_calendar_block(b) for b in blocks])


def _snapshots_before(user, block_id):
    """PAD-772 rule 20: the student's block as it is before an edit writes it (none for a block that
    is not theirs; the edit then answers 404 itself)."""
    row = CalendarBlock.query.filter_by(id=block_id, user_id=user.id).first()
    return [block_snapshot(row)] if row is not None else []


@bp.post("/availability_blockers/decline_covered")
@jwt_required()
def decline_covered_classes():
    """PAD-772 (calendar.student-blockers rule 25, legacy): a build that still asks sends its yes here; the
    listed occurrences are marked "Não vai", each re-checked against the student's stored blockers, and the
    ones that fail are skipped with a reason (a save has already marked what it covers)."""
    from padel_app.services.blocker_decline_service import decline_covered

    user = _require_student()
    data = request.get_json(silent=True) or {}
    return jsonify(decline_covered(user, data.get("occurrences")))


@bp.post("/availability_blockers")
@jwt_required()
def create_availability_blocker():
    user = _require_student()
    data = request.get_json() or {}
    block = create_student_blocker(user.id, data)
    # PAD-772 (calendar.student-blockers rules 19, 21): the saved block marks the classes it covers; the
    # answer says which.
    body = serialize_calendar_block(block)
    body["markedClasses"] = mark_saved(user, [], [block])
    body["coveredClasses"] = []  # rule 25: a build that still asks never asks
    return jsonify(body), 201


@bp.post("/availability_blockers/preview")
@jwt_required()
def preview_availability_blocker():
    """calendar.student-blockers rule 27: what the `POST` (or, with `id`, the `PUT`) would mark now, written nowhere."""
    from padel_app.services.blocker_preview_service import preview_create, preview_update

    user = _require_student()
    data = request.get_json() or {}
    block_id = data.get("id")
    if block_id is None:
        return jsonify({"classesToMark": preview_create(user, data)})
    try:
        block_id = int(block_id)
    except (TypeError, ValueError):
        abort(400, "id must be a block id")
    return jsonify({"classesToMark": preview_update(user, block_id, data)})


@bp.put("/availability_blockers/<int:block_id>")
@jwt_required()
def update_availability_blocker(block_id):
    user = _require_student()
    data = request.get_json() or {}
    before = _snapshots_before(user, block_id)
    block = update_student_blocker(block_id, user.id, data)
    body = serialize_calendar_block(block)
    body["markedClasses"] = mark_saved(user, before, [block])  # rule 20: only what is newly covered
    body["coveredClasses"] = []  # rule 25
    _rule24_give_back(user)  # rule 24: what the edit no longer covers
    return jsonify(body)


@bp.delete("/availability_blockers/<int:block_id>")
@jwt_required()
def delete_availability_blocker(block_id):
    user = _require_student()
    data = request.get_json() or {}
    delete_student_blocker(
        block_id, user.id, data.get("occDate"), data.get("scope", "all")
    )
    _rule24_give_back(user)  # rule 24: the places it took that are still free
    return "", 204


def _schedule_refusal(exc):
    from padel_app.sql_db import db

    db.session.rollback()
    body = {"error": exc.message}
    if exc.field:
        body["field"] = exc.field
    if exc.row is not None:
        body["row"] = exc.row
    return jsonify(body), exc.status


@bp.put("/availability_schedules/<schedule_id>")
@jwt_required()
def put_availability_schedule(schedule_id):
    """PAD-839 (calendar.student-blockers rule 18): write a schedule's rows whole, or nothing."""
    from padel_app.models import CalendarBlock as _Block

    user = _require_student()
    before = [block_snapshot(b) for b in _Block.query.filter_by(user_id=user.id, schedule_id=schedule_id).all()]
    try:
        rows = put_student_schedule(user.id, schedule_id, request.get_json(silent=True) or {})
    except ScheduleError as exc:
        return _schedule_refusal(exc)
    mark_saved(user, before, rows)  # rules 19-20: what the new rows newly cover; the answer stays a bare list
    _rule24_give_back(user)  # rule 24: what the new rows no longer cover
    return jsonify([serialize_calendar_block(b) for b in rows])


@bp.post("/availability_schedules/<schedule_id>/preview")
@jwt_required()
def preview_availability_schedule(schedule_id):
    """calendar.student-blockers rule 27: what the schedule `PUT` would mark now, written nowhere."""
    from padel_app.services.blocker_preview_service import preview_schedule

    user = _require_student()
    try:
        return jsonify({"classesToMark": preview_schedule(user, schedule_id, request.get_json(silent=True) or {})})
    except ScheduleError as exc:
        return _schedule_refusal(exc)


@bp.post("/availability_schedules/<schedule_id>/covered_classes")
@jwt_required()
def availability_schedule_covered_classes(schedule_id):
    """PAD-772 (calendar.student-blockers rule 25, legacy): a build that still asks reads this before the PUT.
    It writes nothing, refuses what the PUT refuses, and answers no classes, so such a build asks nothing
    (the PUT marks them)."""
    user = _require_student()
    try:
        parse_schedule(user.id, schedule_id, request.get_json(silent=True) or {})
    except ScheduleError as exc:
        return _schedule_refusal(exc)
    return jsonify({"coveredClasses": []})


@bp.delete("/availability_schedules/<schedule_id>")
@jwt_required()
def delete_availability_schedule(schedule_id):
    """PAD-839 (calendar.student-blockers rule 18): remove every row of a schedule."""
    user = _require_student()
    try:
        delete_student_schedule(user.id, schedule_id)
    except ScheduleError as exc:
        return _schedule_refusal(exc)
    _rule24_give_back(user)  # rule 24: the places the schedule took that are still free
    return "", 204


@bp.post("/add_coach_level")
@jwt_required()
def add_coach_level():
    data = request.get_json() or {}
    upsert_coach_levels(require_coach(), data)
    return jsonify(data)


@bp.post("/add_evaluation_categories")
@jwt_required()
def add_evaluation_categories():
    data = request.get_json() or {}
    return jsonify(upsert_evaluation_categories(require_coach(), data))


@bp.post("/add_coach_note")
@jwt_required()
def add_coach_note():
    data = request.get_json() or {}
    result, status = add_coach_note_service(require_coach(), data)
    return jsonify(result), status


@bp.post("/add_evaluation_entry")
@jwt_required()
def add_evaluation_entry():
    data = request.get_json() or {}
    result, status = add_evaluation_entry_service(require_coach(), data)
    return jsonify(result), status


# -------------------------------------------------------------------
# EDIT / DOMAIN ACTIONS
# -------------------------------------------------------------------

# PAD-92: `POST /user/<id>` and `POST /club/<id>` were unauthenticated arbitrary
# edits of any user or club row, by id — an anonymous caller could rewrite any
# account. Neither had a caller anywhere in the repos; profile edits go through
# `/api/account/profile` and club edits through the admin editor. Removed.


# -------------------------------------------------------------------
# Coach invitations (clubs.coach-invitation)
# -------------------------------------------------------------------

@bp.post("/club/<int:club_id>/coach-invitations")
@jwt_required()
def create_coach_invitation(club_id):
    data = request.get_json(silent=True) or {}
    coach = require_coach()
    invitation = create_coach_invitation_service(
        club_id, coach, email=data.get("email")
    )
    return jsonify({
        "token": invitation.token,
        "inviteLink": f"/invite/coach/{invitation.token}",
        "expiresAt": invitation.expires_at.isoformat(),
    }), 201


@bp.get("/club/<int:club_id>/coach-invitations")
@jwt_required()
def list_coach_invitations(club_id):
    coach = require_coach()
    invitations = list_coach_invitations_service(club_id, coach)
    return jsonify([
        {
            # clubs.coach-invitation rule 7 (PAD-269): an id, never the token
            "id": inv.id,
            "email": inv.email,
            "expiresAt": inv.expires_at.isoformat(),
            "createdAt": inv.created_at.isoformat() if inv.created_at else None,
        }
        for inv in invitations
    ])


# -------------------------------------------------------------------
# Club join requests (clubs.join-request, PAD-211)
# -------------------------------------------------------------------
# Every route starts with require_coach(): the search and the request are for
# an *approved* coach picking their club on the onboarding screen (a pending
# coach is 403 COACH_NOT_APPROVED, a student 403), and deciding is for
# members of that club (403 otherwise). Never a 500 for the wrong role.


# -------------------------------------------------------------------
# clubs.courts (PAD-194 v1) — a club's courts, managed by its coaches
# -------------------------------------------------------------------

def _court_or_404(court_id):
    from padel_app.models import Court

    return Court.query.get_or_404(court_id)


@bp.get("/club/<int:club_id>/courts")
@jwt_required()
def list_club_courts(club_id):
    from padel_app.services.court_service import list_courts, require_club_member, serialize_court

    require_club_member(require_coach(), club_id)
    return jsonify([serialize_court(c) for c in list_courts(club_id)])


@bp.post("/club/<int:club_id>/courts")
@jwt_required()
def create_club_court(club_id):
    from padel_app.services.court_service import InvalidCourtError, create_court, require_club_member, serialize_court

    require_club_member(require_coach(), club_id)
    try:
        court = create_court(club_id, request.get_json(silent=True) or {})
    except InvalidCourtError as exc:
        return jsonify({"error": str(exc), "code": exc.code}), 400
    return jsonify(serialize_court(court)), 201


@bp.put("/club/<int:club_id>/courts/order")
@jwt_required()
def reorder_club_courts(club_id):
    from padel_app.services.court_service import InvalidCourtError, reorder_courts, require_club_member, serialize_court

    require_club_member(require_coach(), club_id)
    data = request.get_json(silent=True) or {}
    try:
        courts = reorder_courts(club_id, data.get("ids"))
    except InvalidCourtError as exc:
        return jsonify({"error": str(exc), "code": exc.code}), 400
    return jsonify([serialize_court(c) for c in courts])


@bp.patch("/courts/<int:court_id>")
@jwt_required()
def rename_court_route(court_id):
    from padel_app.services.court_service import InvalidCourtError, rename_court, require_club_member, serialize_court

    court = _court_or_404(court_id)
    require_club_member(require_coach(), court.club_id)
    try:
        rename_court(court, request.get_json(silent=True) or {})
    except InvalidCourtError as exc:
        return jsonify({"error": str(exc), "code": exc.code}), 400
    return jsonify(serialize_court(court))


@bp.delete("/courts/<int:court_id>")
@jwt_required()
def delete_court_route(court_id):
    from padel_app.services.court_service import delete_court, require_club_member

    court = _court_or_404(court_id)
    require_club_member(require_coach(), court.club_id)
    delete_court(court)
    return "", 204


@bp.get("/clubs/search")
@jwt_required()
def search_clubs():
    require_coach()
    term = request.args.get("q", "")
    clubs = search_clubs_service(term)
    return jsonify([serialize_club_search_result(c) for c in clubs])


@bp.post("/club/<int:club_id>/join-requests")
@jwt_required()
def create_club_join_request(club_id):
    coach = require_coach()
    request_row = create_club_join_request_service(club_id, coach)
    return jsonify(serialize_club_join_request(request_row)), 201


@bp.get("/club/<int:club_id>/join-requests")
@jwt_required()
def list_club_join_requests(club_id):
    coach = require_coach()
    rows = list_club_join_requests_service(club_id, coach)
    return jsonify([serialize_club_join_request(r) for r in rows])


@bp.post("/club-join-requests/<int:request_id>/approve")
@jwt_required()
def approve_club_join_request(request_id):
    coach = require_coach()
    row = decide_club_join_request_service(request_id, coach, approve=True)
    return jsonify(serialize_club_join_request(row))


@bp.post("/club-join-requests/<int:request_id>/reject")
@jwt_required()
def reject_club_join_request(request_id):
    coach = require_coach()
    row = decide_club_join_request_service(request_id, coach, approve=False)
    return jsonify(serialize_club_join_request(row))


@bp.post("/club-join-requests/<int:request_id>/withdraw")
@jwt_required()
def withdraw_club_join_request(request_id):
    coach = require_coach()
    row = withdraw_club_join_request_service(request_id, coach)
    return jsonify(serialize_club_join_request(row))


# ── PAD-104: classes.class-requests ──────────────────────────────────────────


def _require_student_player():
    player = current_player()
    if player is None:
        abort(403, "Only a student can do that")
    return player


@bp.get("/class-requests")
@jwt_required()
def list_class_requests():
    rows = list_requests_for(current_user())
    return jsonify([serialize_class_request(r) for r in rows])


@bp.get("/class-requests/coaches")
@jwt_required()
def class_request_coaches():
    player = _require_student_player()
    return jsonify(coaches_for_player(player.id))


@bp.get("/class-requests/free-blocks")
@jwt_required()
def class_request_free_blocks():
    player = _require_student_player()
    try:
        coach_id = int(request.args.get("coachId", ""))
    except ValueError:
        abort(400, "coachId is required")
    coach = Coach.query.get_or_404(coach_id)
    if Association_CoachPlayer.query.filter_by(player_id=player.id, coach_id=coach.id).first() is None:
        abort(403, "Not one of your coaches")
    try:
        range_start = datetime.fromisoformat(request.args.get("from", ""))
        range_end = datetime.fromisoformat(request.args.get("to", ""))
    except ValueError:
        abort(400, "from and to must be ISO datetimes")
    range_start, range_end = range_start.replace(tzinfo=None), range_end.replace(tzinfo=None)
    # Rule 10 (PAD-281): re-slotting one's own request — its hold is not busy time.
    exclude_request_id = request.args.get("excludeRequestId", type=int)
    if exclude_request_id is not None:
        # 403 for a missing id too: the student's routes never reveal which ids exist.
        if ClassRequest.query.filter_by(id=exclude_request_id, player_id=player.id).first() is None:
            abort(403, "Not your request")
    return jsonify(free_blocks(coach, range_start, range_end, exclude_request_id=exclude_request_id))


# ── PAD-357: classes.availability + settings.coach-working-hours ─────────────

def _availability_coach_for(player):
    try:
        coach_id = int(request.args.get("coachId", ""))
    except ValueError:
        abort(400, "coachId is required")
    coach = Coach.query.get_or_404(coach_id)
    if Association_CoachPlayer.query.filter_by(player_id=player.id, coach_id=coach.id).first() is None:
        abort(403, "Not one of your coaches")
    return coach


def _csv_arg(name):
    raw = request.args.get(name, "") or ""
    return [u.strip() for u in raw.split(",") if u.strip()]


@bp.get("/availability/participants")
@jwt_required()
def availability_participants():
    """classes.class-requests rule 12: one answer per username, never an oracle."""
    from padel_app.services.availability_service import resolve_participants

    player = _require_student_player()
    coach = _availability_coach_for(player)
    return jsonify(resolve_participants(player, coach, _csv_arg("usernames")))


@bp.get("/availability")
@jwt_required()
def availability():
    """classes.availability rule 2: the free windows for the coach and everyone named."""
    from datetime import date as _date

    from padel_app.services.availability_service import availability_for

    player = _require_student_player()
    coach = _availability_coach_for(player)
    try:
        from_day = _date.fromisoformat(request.args.get("from", ""))
        to_day = _date.fromisoformat(request.args.get("to", ""))
    except ValueError:
        abort(400, "from and to must be ISO dates")
    return jsonify(availability_for(player, coach, from_day, to_day, _csv_arg("participants")))


@bp.get("/coach/working-hours")
@jwt_required()
def get_coach_working_hours():
    from padel_app.services.availability_service import DEFAULT_WINDOW

    coach = require_coach()
    return jsonify({
        "workingHours": coach.working_hours,
        "defaultWindow": {"startTime": DEFAULT_WINDOW[0], "endTime": DEFAULT_WINDOW[1]},
    })


@bp.put("/coach/working-hours")
@jwt_required()
def put_coach_working_hours():
    """settings.coach-working-hours rules 1-2."""
    from padel_app.services.availability_service import DEFAULT_WINDOW, set_working_hours

    coach = require_coach()
    body = request.get_json(silent=True) or {}
    stored = set_working_hours(coach, body.get("workingHours"))
    return jsonify({
        "workingHours": stored,
        "defaultWindow": {"startTime": DEFAULT_WINDOW[0], "endTime": DEFAULT_WINDOW[1]},
    })


@bp.get("/coach/presences-view")
@jwt_required()
def get_coach_presences_view():
    """settings.coach-presences-view rule 1."""
    coach = require_coach()
    return jsonify({"presencesView": coach.presences_view})


@bp.put("/coach/presences-view")
@jwt_required()
def put_coach_presences_view():
    """settings.coach-presences-view rules 1-2: replaces the whole value; null clears it."""
    from padel_app.services.presences_view_service import set_presences_view

    coach = require_coach()
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or "presencesView" not in body:
        # A body with no `presencesView` must not read as "clear it".
        from padel_app.services.availability_service import refuse

        refuse(400, "INVALID_PRESENCES_VIEW", "the body is {presencesView: <object or null>}")
    return jsonify({"presencesView": set_presences_view(coach, body["presencesView"])})


@bp.post("/class-requests")
@jwt_required()
def create_class_request():
    player = _require_student_player()
    row = create_class_request_service(player, request.get_json() or {})
    return jsonify(serialize_class_request(row)), 201


@bp.post("/class-requests/<int:request_id>/withdraw")
@jwt_required()
def withdraw_class_request(request_id):
    row = withdraw_class_request_service(request_id, current_player())
    return jsonify(serialize_class_request(row))


@bp.post("/class-requests/<int:request_id>/accept-proposal")
@jwt_required()
def accept_class_request_proposal(request_id):
    row = answer_proposal_service(request_id, current_player(), accept=True, data=request.get_json(silent=True) or {})
    return jsonify(serialize_class_request(row))


@bp.post("/class-requests/<int:request_id>/decline-proposal")
@jwt_required()
def decline_class_request_proposal(request_id):
    row = answer_proposal_service(request_id, current_player(), accept=False, data=request.get_json(silent=True) or {})
    return jsonify(serialize_class_request(row))


@bp.post("/class-requests/<int:request_id>/counter-proposal")
@jwt_required()
def counter_class_request_proposal(request_id):
    """Rule 10 (PAD-281): the student proposes another time back to the coach."""
    row = counter_proposal_service(request_id, _require_student_player(), request.get_json(silent=True) or {})
    return jsonify(serialize_class_request(row))


@bp.post("/class-requests/<int:request_id>/<any(accept, decline, propose):action>")
@jwt_required()
def decide_class_request(request_id, action):
    coach = require_coach()
    row = decide_class_request_service(request_id, coach, action=action, data=request.get_json(silent=True) or {})
    return jsonify(serialize_class_request(row))


# ── PAD-131: classes.join-requests (rule 15) ─────────────────────────────────


@bp.get("/class-join-requests")
@jwt_required()
def list_class_join_requests():
    """classes.join-requests rule 17 (PAD-460): the request lists' academy rows."""
    from padel_app.services.class_join_request_service import list_join_requests_for

    return jsonify(list_join_requests_for(current_user()))


@bp.post("/class-join-requests")
@jwt_required()
def create_class_join_request():
    player = current_player()
    if player is None:
        abort(403, "Only a student can ask to join a class")
    data = request.get_json() or {}
    row, created = create_join_request_service(
        player, data.get("model"), data.get("originalId"), data.get("date"), note=data.get("note"),
        side=data.get("side"), private_confirmed=data.get("privateConfirmed"),  # PAD-929 (rule 22)
    )
    return jsonify(serialize_join_request(row)), (201 if created else 200)


# PAD-358 (classes.academy-class-booking): the "Marcar Aula" wizard's academy step.
@bp.get("/academy-classes")
@jwt_required()
def list_academy_classes_route():
    from padel_app.services.academy_class_service import LESSON_LIST_TYPES, list_academy_classes

    player = current_player()
    if player is None or current_coach() is not None:
        abort(403, "Only a student can list a coach's academy classes")
    if not request.args.get("coachId"):
        abort(400, "coachId is required")
    # PAD-929 (rule 9): exactly one of the types, checked before the roster. With no `type`, a
    # client that declares `private-confirm` gets academy classes only; an older app has no private
    # list, so it keeps both types in this one, as before PAD-929 (rule 2).
    from padel_app.utils.client_capabilities import PRIVATE_CONFIRM, client_declares

    if "type" in request.args:
        lesson_type = request.args["type"]
        if lesson_type not in LESSON_LIST_TYPES:
            abort(400, f"type must be one of {', '.join(LESSON_LIST_TYPES)}")
    else:
        lesson_type = LESSON_LIST_TYPES[0] if client_declares(PRIVATE_CONFIRM) else None
    return jsonify(list_academy_classes(player, request.args.get("coachId"), lesson_type=lesson_type))


@bp.post("/class-waiting-list")
@jwt_required()
def join_class_waiting_list_route():
    from padel_app.services.academy_class_service import join_class_waiting_list_service

    player = current_player()
    if player is None:
        abort(403, "Only a student can join a waiting list")
    data = request.get_json() or {}
    entry, created = join_class_waiting_list_service(
        player, data.get("model"), data.get("originalId"), data.get("date"), side=data.get("side"),
        sides=data.get("sides") if data.get("sides") in ("own", "other", "both") else None,  # engine-settings rule 4
        private_confirmed=data.get("privateConfirmed"),  # PAD-929 (join-requests rule 22)
    )
    return jsonify({"lessonInstanceId": entry.lesson_instance_id, "onWaitingList": True,
                    "side": entry.side}), (201 if created else 200)  # PAD-672: the side stored


@bp.get("/class-waiting-list")
@jwt_required()
def list_class_waiting_list_route():
    """classes.academy-class-booking rule 11 (PAD-504): the student's waiting lists, for their
    request history. Any caller with a player profile, as join and leave."""
    from padel_app.services.academy_class_service import list_waiting_list_for

    player = current_player()
    if player is None:
        abort(403, "Only a student has waiting lists")
    return jsonify(list_waiting_list_for(player))


@bp.post("/class-waiting-list/<int:instance_id>/leave")
@jwt_required()
def leave_class_waiting_list_route(instance_id):
    from padel_app.services.academy_class_service import leave_class_waiting_list_service

    player = current_player()
    if player is None:
        abort(403, "Only a student can leave a waiting list")
    entry = leave_class_waiting_list_service(player, instance_id)
    return jsonify({"lessonInstanceId": entry.lesson_instance_id, "onWaitingList": False})


@bp.post("/class-join-requests/<int:request_id>/withdraw")
@jwt_required()
def withdraw_class_join_request(request_id):
    row = withdraw_join_request_service(request_id, current_player())
    return jsonify(serialize_join_request(row))


@bp.post("/class-join-requests/<int:request_id>/accept")
@jwt_required()
def accept_class_join_request(request_id):
    coach = require_coach()
    data = request.get_json(silent=True) or {}
    row = decide_join_request_service(
        request_id, coach, accept=True, confirm=bool(data.get("confirm"))
    )
    return jsonify(serialize_join_request(row))


@bp.post("/class-join-requests/<int:request_id>/reject")
@jwt_required()
def reject_class_join_request(request_id):
    coach = require_coach()
    row = decide_join_request_service(request_id, coach, accept=False)
    return jsonify(serialize_join_request(row))


@bp.get("/coach-invitations/<token>")
def get_coach_invitation(token):
    invitation = get_coach_invitation_service(token)
    return jsonify({
        "clubName": invitation.club.name,
        "status": invitation.status,
    })


@bp.post("/coach-invitations/<token>/accept")
# clubs.coach-invitation rule 9 (PAD-477): a 409 does not use the invitation, so without this
# a pending link answers "does this email have an account" for its whole life. Sign-up's budget.
@rate_limited("register")
@jwt_required(optional=True)
def accept_coach_invitation(token):
    data = request.get_json(silent=True) or {}

    coach = None
    user_id = get_jwt_identity()
    if user_id is not None:
        user = User.query.get(int(user_id))
        coach = user.coach if user else None

    if coach is not None:
        accept_coach_invitation_service(token, coach=coach)
        return jsonify({"success": True})

    from padel_app.services.registration_service import RegistrationError

    try:
        user = accept_coach_invitation_service(token, data=data)
    except RegistrationError as exc:
        # PAD-457: the birth-date refusals answer as sign-up's do.
        # As sign-up's errors: `field` and `code` only when there is one.
        payload = {"error": exc.message}
        if exc.field:
            payload["field"] = exc.field
        if getattr(exc, "code", None):
            payload["code"] = exc.code
        return jsonify(payload), exc.status
    return jsonify({
        "accessToken": issue_access_token(user.id),
    })


@bp.post("/coach-invitations/<token>/revoke")
@jwt_required()
def revoke_coach_invitation(token):
    coach = require_coach()
    revoke_coach_invitation_service(token, coach)
    return jsonify({"success": True})


@bp.post("/club/<int:club_id>/coach-invitations/<int:invitation_id>/revoke")
@jwt_required()
def revoke_coach_invitation_by_id(club_id, invitation_id):
    """clubs.coach-invitation rule 7 (PAD-269): revoke from the club's list by id."""
    coach = require_coach()
    revoke_coach_invitation_by_id_service(club_id, invitation_id, coach)
    return jsonify({"success": True})


# -------------------------------------------------------------------
# Player invitations (players.invite-completion)
# -------------------------------------------------------------------

@bp.post("/incomplete_player")
@jwt_required()
def create_incomplete_player():
    data = request.get_json() or {}
    # PAD-92: the invitation is always issued by the CALLING coach. The body's
    # legacy `coachId` is kept for payload compatibility but only as an
    # assertion — it may not name a different coach.
    coach = require_coach()
    assert_acting_coach(coach, data.get("coachId"))
    require_club()  # clubs.join-request rule 8: 409 NO_CLUB, never a 500
    require_adults_confirmation(data)  # players.create rule 10 (PAD-642)
    data["coachId"] = coach.id
    invitation = create_incomplete_player_service(data)
    return jsonify({
        "token": invitation.token,
        "inviteLink": f"/invite/player/{invitation.token}",
        "expiresAt": invitation.expires_at.isoformat(),
    }), 201


@bp.get("/player-invitations/<token>")
def get_player_invitation(token):
    invitation = get_player_invitation_service(token)
    return jsonify({
        "playerName": invitation.player.user.name,
        "status": invitation.status,
    })


@bp.post("/player-invitations/<token>/accept")
def accept_player_invitation(token):
    data = request.get_json(silent=True) or {}
    from padel_app.services.registration_service import RegistrationError

    try:
        user = accept_player_invitation_service(token, data=data)
    except RegistrationError as exc:
        # PAD-457: the birth-date refusals answer as sign-up's do.
        return jsonify({"error": exc.message, "field": exc.field, "code": exc.code}), exc.status
    return jsonify({
        "accessToken": issue_access_token(user.id),
    })


@bp.post("/player-invitations/<token>/revoke")
@jwt_required()
def revoke_player_invitation(token):
    coach = require_coach()
    revoke_player_invitation_service(token, coach)
    return jsonify({"success": True})


# ---------------------------------------------------------------------------
# players.claim (PAD-213): fold a coach-created placeholder into the student's
# real account. Trigger A: the invite link opened while signed in. Trigger B:
# the coach asks by exact username and the student accepts.
# ---------------------------------------------------------------------------

@bp.post("/player-invitations/<token>/claim")
@jwt_required()
def claim_player_invitation(token):
    from padel_app.services.player_invitation_service import (
        claim_player_invitation_service,
    )

    user = current_user()
    return jsonify(claim_player_invitation_service(token, user))


@bp.post("/player/<int:player_id>/claim-requests")
@jwt_required()
def create_player_claim_request(player_id):
    from padel_app.services.player_claim_service import (
        create_claim_request_service,
        serialize_claim_request,
    )

    coach = require_coach()
    data = request.get_json(silent=True) or {}
    # players.claim rule 4b (PAD-528): a roster pick instead of a username.
    req = create_claim_request_service(
        player_id, coach, data.get("username"), target_player_id=data.get("targetPlayerId"),
    )
    return jsonify(serialize_claim_request(req)), 201


@bp.get("/player/<int:player_id>/claim-candidates")
@jwt_required()
def list_player_claim_candidates(player_id):
    """players.claim rule 4b (PAD-528): the coach's own students who could be
    this placeholder's real account, same-name matches first."""
    from padel_app.services.player_claim_service import list_claim_candidates_service

    coach = require_coach()
    return jsonify(list_claim_candidates_service(player_id, coach, request.args.get("search")))


@bp.get("/player/<int:player_id>/merge-preview")
@jwt_required()
def preview_player_merge(player_id):
    """players.claim rule 5j (PAD-528): the coach's dry run before sending."""
    from padel_app.services.player_claim_service import preview_merge_for_coach_service

    coach = require_coach()
    return jsonify(preview_merge_for_coach_service(player_id, coach, request.args.get("targetPlayerId")))


@bp.get("/player-claim-requests/<int:request_id>/preview")
@jwt_required()
def preview_player_claim_request(request_id):
    """players.claim rule 5j (PAD-528): the student's dry run before accepting."""
    from padel_app.services.player_claim_service import preview_claim_request_service

    return jsonify(preview_claim_request_service(request_id, current_user()))


@bp.get("/player-claim-requests")
@jwt_required()
def list_my_player_claim_requests():
    from padel_app.services.player_claim_service import (
        list_my_claim_requests_service,
        serialize_claim_request,
    )

    user = current_user()
    return jsonify([serialize_claim_request(r) for r in list_my_claim_requests_service(user)])


@bp.post("/player-claim-requests/<int:request_id>/accept")
@jwt_required()
def accept_player_claim_request(request_id):
    from padel_app.services.player_claim_service import (
        decide_claim_request_service,
        serialize_claim_request,
    )

    req = decide_claim_request_service(request_id, current_user(), accept=True)
    return jsonify(serialize_claim_request(req))


@bp.post("/player-claim-requests/<int:request_id>/reject")
@jwt_required()
def reject_player_claim_request(request_id):
    from padel_app.services.player_claim_service import (
        decide_claim_request_service,
        serialize_claim_request,
    )

    req = decide_claim_request_service(request_id, current_user(), accept=False)
    return jsonify(serialize_claim_request(req))


@bp.post("/player-claim-requests/<int:request_id>/revoke")
@jwt_required()
def revoke_player_claim_request(request_id):
    from padel_app.services.player_claim_service import (
        revoke_claim_request_service,
        serialize_claim_request,
    )

    coach = require_coach()
    req = revoke_claim_request_service(request_id, coach)
    return jsonify(serialize_claim_request(req))


# ---------------------------------------------------------------------------
# players.join-token (PAD-212): a coach's reusable QR / link a signed-in
# student redeems. Coach side needs an approved coach with a club; the preview
# is public; accept takes the acting player from the JWT and nothing else.
# ---------------------------------------------------------------------------

@bp.post("/coach/join-token")
@jwt_required()
def mint_join_token():
    coach = require_coach()
    club = require_club()  # 409 NO_CLUB, never a 500
    return jsonify(mint_join_token_service(coach, club)), 201


@bp.get("/coach/join-token")
@jwt_required()
def get_join_token():
    coach = require_coach()
    return jsonify(get_active_join_token_service(coach))


@bp.get("/join-tokens/<token>")
def preview_join_token(token):
    return jsonify(get_join_token_preview_service(token))


@bp.post("/join-tokens/<token>/accept")
@jwt_required()
def accept_join_token(token):
    # players.join-token rule 5: the acting player is the JWT identity. The
    # body is deliberately ignored so a caller cannot enrol somebody else.
    user = current_user()
    return jsonify(accept_join_token_service(token, user))


# PAD-92: `POST /lesson/<id>` and `POST /calendar_block/<id>` were
# unauthenticated edits of any lesson or block by id. Both are dead legacy
# duplicates — the apps edit classes through `/edit_class` and blocks through the
# `@jwt_required()` `PUT /calendar_block/<id>`. Removed.


def _player_in_class(player_id, lesson_id, instance_id=None):
    """PAD-258: an instance link, a presence row, or lesson-level enrolment."""
    if player_id in (None, ""):
        return False
    if instance_id is not None:
        # PAD-259: the presence row is the enrolment.
        if Presence.query.filter_by(
            player_id=player_id, lesson_instance_id=instance_id
        ).first() is not None:
            return True
    if lesson_id is not None:
        return Association_PlayerLesson.query.filter_by(
            player_id=player_id, lesson_id=lesson_id
        ).first() is not None
    return False


@bp.post("/class_instance/presences/confirm")
@jwt_required()
def confirm_presences():
    from padel_app.services.notification_service import _is_semi_auto, get_or_create_config

    data = request.get_json() or {}
    # PAD-258 / audit H4 — attendance.confirm rule 17: this was JWT-only with
    # no owner check and upserted any player id. Resolve the target the same
    # way the service does and refuse before anything is materialised.
    coach = require_coach()
    ci = data.get("classInstance") or {}
    event_id = str(ci.get("id") or "")
    if event_id.startswith("lessoninstance-"):
        is_instance = True
    elif event_id.startswith("lesson-"):
        is_instance = False
    else:
        is_instance = bool(ci.get("parentClassId"))
    target = require_owned_class(
        coach, "lessoninstance" if is_instance else "lesson", ci.get("originalId")
    )
    target_lesson_id = target.lesson_id if is_instance else target.id
    target_instance_id = target.id if is_instance else None
    for item in data.get("presences") or []:
        pid = item.get("playerId")
        on_roster = pid not in (None, "") and Association_CoachPlayer.query.filter_by(
            coach_id=coach.id, player_id=pid
        ).first() is not None
        if not on_roster and not _player_in_class(pid, target_lesson_id, target_instance_id):
            abort(403, "Not authorized to record attendance for this player")
    # PAD-567 (attendance.validation rule 26): which rows are being cleared, and whether
    # any of them was an absence — read BEFORE the write, so the semi-automatic recompute
    # below knows a suggestion may have been born of it.
    clear_ids = [
        int(it["playerId"]) for it in (data.get("presences") or [])
        if it.get("clear") and it.get("playerId") not in (None, "")
    ]
    cleared_an_absence = False
    if clear_ids and is_instance:
        from padel_app.models import Presence as _Presence

        cleared_an_absence = (
            _Presence.query.filter(
                _Presence.lesson_instance_id == target.id,
                _Presence.player_id.in_(clear_ids),
                _Presence.status == "absent",
            ).first()
            is not None
        )
    presences = confirm_presences_service(data['classInstance'], data['presences'])

    notified_players = []
    invitations_queued = False
    approval_bundle = None
    if cleared_an_absence and presences:
        instance = presences[0].lesson_instance
        from padel_app.services.engine_switch import engine_for

        # notifications.config rule 18 (PAD-944 review, CONFIG-98): with no engine session there is nothing to
        # re-derive, and the recompute's 409 would answer an error for a save that was written.
        if instance and instance.start_datetime > club_now_naive() and engine_for(instance) == "new":
            config = get_or_create_config(coach.id)
            if _is_semi_auto(config):
                # A suggestion born of the cleared absence is withdrawn and the class's
                # suggestion state re-derived (notifications.semi-auto-approval rule 12).
                from padel_app.services import replacement_approval_service as _approvals

                recomputed = _approvals.recompute_suggestions(instance.id, coach.id)
                if recomputed.get("state") == "pending":
                    approval_bundle = recomputed.get("bundle")
    # PAD-944 3b (notifications.config rule 18): an absence the sheet saves reaches the engine through
    # confirm_presences_service (add_presences); nothing here invites outside it.
    return jsonify({
        "presences": serialize_presences(presences),
        "notifiedPlayers": notified_players,
        "invitationsQueued": invitations_queued,  # PAD-733
        "approvalBundle": approval_bundle,
        # PAD-567: the rows this call cleared back to "no answer".
        "cleared": clear_ids,
    })


# PAD-92: `POST /lesson/<id>/status` was an unauthenticated status mutation on
# any lesson by id, with no caller in any repo. Removed.


def _assert_owns_class_payload(coach, data):
    """Shared guard for /edit_class and /remove_class (PAD-92).

    Both take ``{"event": {"model": ..., "originalId": ...}, "scope": ...}`` and
    hand it straight to a service that resolves the row by id. Resolve and
    ownership-check the target here, BEFORE the service mutates anything.
    """
    event = data.get("event") or {}
    model = event.get("model")
    original_id = event.get("originalId")

    # Payload-shape errors stay 400 — the services already return that, and we
    # must not turn a malformed body into a misleading 403.
    if not model or original_id in (None, ""):
        return None
    return require_owned_class(coach, model, original_id)


@bp.post("/edit_class")
@jwt_required()
def edit_class():
    from padel_app.services.court_service import CourtNotInClubError

    data = request.get_json() or {}
    _assert_owns_class_payload(require_coach(), data)
    try:
        result, status = edit_class_service(data)
    except CourtNotInClubError as e:
        # clubs.courts rule 6 (PAD-194); B-266: name the field.
        return jsonify({"error": str(e), "code": e.code, "fields": ["courtId"]}), 400
    # PAD-387: the service refuses a sent-empty NOT NULL value before writing; any
    # other NotNullableFieldError is answered 400 by the blueprint handler (PAD-385).
    return jsonify(result), status


@bp.post("/remove_class")
@jwt_required()
def remove_class():
    data = request.get_json() or {}
    _assert_owns_class_payload(require_coach(), data)
    result, status = remove_class_service(data)
    return jsonify(result), status


@bp.post("/class_cancellation_preview")
@jwt_required()
def class_cancellation_preview():
    """PAD-840 (classes.delete rule 12): the message a removal with this reason would send."""
    from padel_app.services.system_messages import cancellation_preview

    data = request.get_json() or {}
    source = _assert_owns_class_payload(require_coach(), data)
    parsed = parse_cancel_reason(data)
    override = parse_message_override(data)
    if source is None or parsed is None or override is None:
        return jsonify({"error": "Invalid payload"}), 400
    reason, send = parsed
    return jsonify(cancellation_preview(source, reason if send else "", override))


@bp.get("/class/<int:lesson_id>/cancellations")
@jwt_required()
def class_cancellations(lesson_id):
    """PAD-840 (classes.delete rule 14): the kept cancellations, for the class's own coach."""
    lesson = require_owned_class(require_coach(), "Lesson", lesson_id)
    return jsonify({"cancellations": lesson_cancellations(lesson)})


UNIQUE_FIELD_CHECKS = {
    ("user", "username"),
    ("user", "email"),
}

# Fields that are NOT DB-unique but where we still want to WARN about duplicates
# (PAD-17). Matching is exact but case-insensitive. These never block the caller —
# the frontend surfaces them as a non-blocking warning.
#
# PAD-17 fix: the name warn-check is scoped to the REQUESTING coach's own roster
# (Association_CoachPlayer). A globally-unscoped match warned coaches about
# identically-named players at *other* clubs — a false positive. The warn now
# only fires when the duplicate name belongs to a player in the caller's roster,
# which the message reflects.
WARN_DUPLICATE_CHECKS = {
    ("user", "name"): "You already have a player with this name",
}


@bp.post("/check_field_available")
@jwt_required()
def check_field_available():
    """Check whether a field value is available for any whitelisted model.

    Two kinds of checks are supported:
      * UNIQUE_FIELD_CHECKS  — hard uniqueness (username, email). Exact match,
        matched GLOBALLY across the table (these are true DB uniqueness rules).
      * WARN_DUPLICATE_CHECKS — non-unique fields (name) where we only WARN about
        duplicates. Matched case-insensitively and scoped to the requesting
        coach's own roster (see below).

    In both cases a duplicate returns HTTP 409 with a human-readable ``message``.
    The frontend decides whether a 409 blocks submission (unique fields) or is a
    soft warning (duplicate fields).

    Scoping (name warn-check): the roster checked is the CALLER's own, taken from
    the JWT (PAD-92); only players in that coach's ``Association_CoachPlayer``
    roster are considered. A ``scope`` (or ``coach``) field in the body is optional
    and only an assertion: when present it must name the caller's coach id. A
    missing ``scope`` does not skip the warning. A caller with no coach (a student)
    has no roster, so the warn is skipped (``available: true``) rather than
    falling back to a global match, which would resurface the cross-club false
    positive.
    """
    data = request.get_json() or {}
    model_key = (data.get("model") or "").strip().lower()
    field = (data.get("field") or "").strip()
    value = (data.get("value") or "").strip()

    is_unique = (model_key, field) in UNIQUE_FIELD_CHECKS
    warn_message = WARN_DUPLICATE_CHECKS.get((model_key, field))

    if not is_unique and warn_message is None:
        abort(400, "Check not allowed")
    if not value:
        return jsonify({"available": True})

    # Both check tables above only name "user".
    ModelClass = {"user": User}[model_key]
    column = getattr(ModelClass, field)

    if is_unique:
        if field == "username":
            # auth.register rule 2a (PAD-799): a username is taken in any case.
            from padel_app.tools.username_tools import username_taken

            exists = username_taken(value)
        else:
            exists = ModelClass.query.filter_by(**{field: value}).first() is not None
        message = f"This {field} is already taken"
    else:
        # Warn-only duplicate field (name): case-insensitive exact match, scoped
        # to the requesting coach's roster.
        from sqlalchemy import func

        # PAD-92: the roster scope is the CALLER's own coach id, taken from the
        # JWT. Previously it came from the request body, which let an anonymous
        # caller probe any coach's roster for the names on it. The legacy body
        # field is still accepted, but only as an assertion.
        claimed_scope = data.get("scope", data.get("coach"))
        caller_coach = current_coach()
        if caller_coach is None:
            # A student has no roster to check against — skip the warn rather
            # than falling back to a global match.
            return jsonify({"available": True})
        assert_acting_coach(caller_coach, claimed_scope)
        coach_id = caller_coach.id

        exists = (
            ModelClass.query
            .join(Player, Player.user_id == User.id)
            .join(
                Association_CoachPlayer,
                Association_CoachPlayer.player_id == Player.id,
            )
            .filter(Association_CoachPlayer.coach_id == coach_id)
            .filter(func.lower(column) == value.lower())
            .first()
        ) is not None
        message = warn_message

    if exists:
        return jsonify({"available": False, "message": message}), 409
    return jsonify({"available": True})


@bp.post("/add_player")
@jwt_required()
def add_player():
    data = request.get_json() or {}
    # PAD-92: the new player joins the CALLING coach's roster.
    coach = require_coach()
    assert_acting_coach(coach, data.get("coachId"))
    require_club()  # clubs.join-request rule 8: 409 NO_CLUB, never a 500
    require_adults_confirmation(data)  # players.create rule 10 (PAD-642)
    data["coachId"] = coach.id
    coach_player_info = add_player_service(data)
    return jsonify(coach_player_info)


@bp.post("/edit_player")
@jwt_required()
def edit_player():
    data = request.get_json() or {}
    # PAD-92: `player.coachId` used to select which coach-player relation to
    # edit, straight from the body — so any caller could rewrite any coach's
    # notes/level/side for any player. Pin it to the JWT and require the player
    # to actually be on the caller's roster.
    coach = require_coach()
    player_info = data.get("player") or {}
    assert_acting_coach(coach, player_info.get("coachId"))
    require_own_roster_relation(coach, player_info.get("playerId"))
    player_info["coachId"] = coach.id
    data["player"] = player_info
    # PAD-388: an empty name, an account holder's e-mail or a 0 level raises
    # NotNullableFieldError before any write; the blueprint handler answers 400.
    coach_player_info = edit_player_service(data)
    return jsonify(coach_player_info)


@bp.post("/remove_player")
@jwt_required()
def remove_player():
    data = request.get_json() or {}
    # PAD-92: a coach may only remove a player from their OWN roster.
    coach = require_coach()
    assert_acting_coach(coach, data.get("coachId"))
    require_own_roster_relation(coach, data.get("playerId"))
    data["coachId"] = coach.id
    # players.remove rules 4-6 (PAD-274): disconnect, or delete a placeholder; audited.
    result, status = remove_player_service(data, actor_user_id=coach.user_id)
    return jsonify(result), status


@bp.get("/player/<int:player_id>/removal_impact")
@jwt_required()
def player_removal_impact_route(player_id):
    """players.remove rule 7 (PAD-274): which removal the coach gets, and what it takes."""
    from padel_app.services.player_service import player_removal_impact

    coach = require_coach()
    require_own_roster_relation(coach, player_id)
    return jsonify(player_removal_impact(coach.id, player_id)), 200


@bp.post("/delete/coach_level")
@jwt_required()
def delete_coach_level():
    """PAD-92: previously an anonymous `id`-only delete of any coach's level."""
    from padel_app.services.coach_service import delete_coach_level_service

    data = request.get_json() or {}
    coach = require_coach()
    rel = CoachLevel.query.filter_by(id=_required_int_id(data)).first_or_404()
    if rel.coach_id != coach.id:
        abort(403, "Not authorized to delete this level")
    # levels.coach-levels rule 11 (PAD-255): unassign, never delete the players.
    delete_coach_level_service(coach, rel.id)
    return jsonify({"status": "Removed coach levels"}), 200


@bp.post("/delete/evaluation_category")
@jwt_required()
def delete_evaluation_category():
    """PAD-92: previously an anonymous `id`-only delete of any coach's category."""
    data = request.get_json() or {}
    coach = require_coach()
    rel = EvaluationCategory.query.filter_by(id=_required_int_id(data)).first_or_404()
    if rel.coach_id != coach.id:
        abort(403, "Not authorized to delete this evaluation category")
    # evaluations.legacy-client-contract (R-047, PAD-363): an App Store build
    # cannot delete what it cannot see. Competencies have their own delete.
    if not rel.is_legacy:
        abort(403, "Not a legacy evaluation category")
    # evaluations.categories rule 7 (PAD-274): the scores go with it; audited.
    from padel_app.services.coach_service import delete_evaluation_category_service

    delete_evaluation_category_service(rel, actor_user_id=coach.user_id)
    return jsonify({"status": "Removed evaluation categories"}), 200


@bp.get("/evaluation_category/<int:category_id>/impact")
@jwt_required()
def evaluation_category_impact_route(category_id):
    """evaluations.categories rule 7 (PAD-274): what deleting this category removes."""
    from padel_app.services.coach_service import evaluation_category_impact

    coach = require_coach()
    category = EvaluationCategory.query.filter_by(id=category_id).first_or_404()
    if category.coach_id != coach.id:
        abort(403, "Not authorized to read this evaluation category")
    return jsonify(evaluation_category_impact(category)), 200


@bp.post("/delete/coach_note")
@jwt_required()
def delete_coach_note():
    """PAD-92: previously an anonymous `id`-only delete of any coach's note.

    A note hangs off an ``Association_CoachPlayer`` row, so ownership is that
    relation's ``coach_id``.
    """
    data = request.get_json() or {}
    coach = require_coach()
    rel = CoachPlayerNote.query.filter_by(id=_required_int_id(data)).first_or_404()
    if rel.coach_player is None or rel.coach_player.coach_id != coach.id:
        abort(403, "Not authorized to delete this note")
    rel.delete()
    return jsonify({"status": "Removed coach note"}), 200


# -------------------------------------------------------------------
# Import
# -------------------------------------------------------------------
# Maps AI table display names -> (bulk_fn, needs_club).
# Order defines the dependency-safe import sequence.
_TABLE_MAP = [
    # Inferred reference data — must come before anything that depends on them.
    ("Coach Levels",          bulk_create_coach_levels,                                          False),
    ("Evaluation Categories", bulk_create_evaluation_categories,                                 False),
    # Main data — in dependency order.
    ("Players",               bulk_create_players,                                               True),
    ("Classes",               bulk_create_lessons,                                               True),
    ("Players in Classes",    bulk_create_player_lesson_associations,                            False),
    ("Presences",             bulk_create_presences,                                             False),
    ("Evaluations",           bulk_create_evaluation_entries,                                    False),
    ("Strengths",             lambda rows, coach: bulk_create_coach_notes(rows, coach, "strength"), False),
    ("Weaknesses",            lambda rows, coach: bulk_create_coach_notes(rows, coach, "weakness"), False),
]
_TABLE_NAMES = {entry[0] for entry in _TABLE_MAP}


@bp.post("/import/analyze")
@jwt_required()
def import_analyze():
    file = request.files.get("file")
    if not file:
        return jsonify({"error": "No file provided"}), 400

    coach = require_coach()

    file_bytes = file.read()

    # import.analyze rule 7 (PAD-293, B-070): the SSE body below is iterated
    # after Flask has popped this request's context, so nothing inside the
    # stream may touch the database. Everything the analysis needs from it is
    # read HERE and handed in; a failure here is a normal error response, not a
    # warning the stream would swallow.
    from padel_app.services.coach_service import get_coach_levels

    existing_levels = [
        {"code": level.code, "label": level.label} for level in get_coach_levels(coach.id)
    ]

    # Optional: user can select which tables to import via query param or form field.
    # e.g. ?tables=Players,Classes,Presences  or  form field "tables"
    # If not provided, defaults to all tables.
    tables_param = request.form.get("tables") or request.args.get("tables")
    requested_tables = None
    if tables_param:
        requested_tables = [t.strip() for t in tables_param.split(",") if t.strip() in _TABLE_NAMES]
        if not requested_tables:
            requested_tables = None  # fall back to all

    return Response(
        stream_import_analysis(
            file_bytes,
            coach_id=coach.id,
            requested_tables=requested_tables,
            existing_levels=existing_levels,
        ),
        mimetype="text/event-stream",
        headers={"X-Accel-Buffering": "no", "Cache-Control": "no-cache"},
    )


def _run_import_confirm(data, coach, club):
    """Shared bulk-import worker.

    Runs the per-table import loop and yields SSE-shaped progress events so a
    streaming response can keep the connection alive (avoiding a false gateway
    504 on large uploads). The final ``done`` event carries the same results
    dict the JSON endpoint returns.

    Yielded event shapes::

        {"type": "progress", "table": <str|None>, "done": <int>, "total": <int>}
        {"type": "done", "results": {TableName: {imported, errors, created_ids}}}
        {"type": "error", "message": <str>}

    Individual ``bulk_create_*`` services already commit per row and collect
    their own per-row errors, so already-imported rows persist even if a later
    table fails — matching the previous behaviour.
    """
    import json
    from padel_app.sql_db import db
    from padel_app.models.bulk_import import BulkImport

    results = {}
    all_created_ids = {}
    summary = {}

    tables_to_run = [
        (name, fn, needs_club)
        for (name, fn, needs_club) in _TABLE_MAP
        if data.get(name)
    ]
    total = len(tables_to_run)

    try:
        for idx, (table_name, fn, needs_club) in enumerate(tables_to_run):
            rows = data.get(table_name)
            # Emit progress before each table so bytes flow to the client and
            # the gateway never idle-times-out mid-import.
            yield {"type": "progress", "table": table_name, "done": idx, "total": total}
            print(f"Importing {len(rows)} to {table_name}")

            if needs_club:
                # Players is the reported slow path — stream row-level progress
                # from it so a single large player list can't exceed the gateway
                # timeout on its own.
                if getattr(fn, "supports_progress", False):
                    result = None
                    for step in fn(rows, coach, club, stream=True):
                        if isinstance(step, dict) and step.get("_progress"):
                            yield {
                                "type": "progress",
                                "table": table_name,
                                "done": idx,
                                "total": total,
                                "rows_done": step["done"],
                                "rows_total": step["total"],
                            }
                        else:
                            result = step
                else:
                    result = fn(rows, coach, club)
            else:
                result = fn(rows, coach)

            results[table_name] = result

            # Collect created IDs for tracking
            if result.get("created_ids"):
                for key, ids in result["created_ids"].items():
                    all_created_ids.setdefault(key, []).extend(ids)

            # Build summary of imported counts
            if result.get("imported", 0) > 0:
                summary[table_name] = result["imported"]

        # Create a BulkImport record if anything was imported
        if summary:
            bulk_import = BulkImport(
                coach_id=coach.id,
                filename=data.get("_filename"),
                status="active",
                summary=json.dumps(summary),
                record_ids=json.dumps(all_created_ids),
            )
            db.session.add(bulk_import)
            db.session.commit()

        yield {"type": "progress", "table": None, "done": total, "total": total}
        yield {"type": "done", "results": results}

    except Exception as exc:  # infrastructure-level safety net
        db.session.rollback()
        yield {"type": "error", "message": str(exc)}


@bp.post("/import/confirm")
@jwt_required()
def import_confirm():
    """JSON import endpoint (kept for API/back-compat).

    Drains the shared worker and returns the same results dict as before.
    """
    coach = require_coach()
    club = require_club()
    data = request.get_json() or {}
    if data.get("Players"):
        require_adults_confirmation(data)  # import.confirm rule 9 (PAD-642)

    final = {}
    for ev in _run_import_confirm(data, coach, club):
        if ev["type"] == "done":
            final = ev["results"]
        elif ev["type"] == "error":
            return jsonify({"error": ev["message"]}), 500

    return jsonify(final)


@bp.post("/import/confirm/stream")
@jwt_required()
def import_confirm_stream():
    """Streaming import endpoint used by the frontend.

    Emits SSE progress events while importing so the connection stays alive and
    the front gateway never returns a false 504 on large uploads. The terminal
    ``done`` event carries the same results dict as ``/import/confirm``.
    """
    from flask import stream_with_context

    coach = require_coach()
    club = require_club()
    data = request.get_json() or {}
    if data.get("Players"):
        require_adults_confirmation(data)  # import.confirm rule 9, refused before the first event

    def gen():
        # Initial keepalive comment flushes headers immediately.
        yield ": keepalive\n\n"
        for ev in _run_import_confirm(data, coach, club):
            yield f"data: {json.dumps(ev)}\n\n"

    return Response(
        stream_with_context(gen()),
        mimetype="text/event-stream",
        headers={"X-Accel-Buffering": "no", "Cache-Control": "no-cache"},
    )


@bp.get("/import/history")
@jwt_required()
def import_history():
    from padel_app.services.import_service import get_import_history
    coach = require_coach()
    return jsonify(get_import_history(coach))


@bp.post("/import/<int:import_id>/revert")
@jwt_required()
def import_revert(import_id):
    from padel_app.services.import_service import revert_import
    coach = require_coach()

    result = revert_import(import_id, coach)
    if isinstance(result, tuple):
        return jsonify(result[0]), result[1]
    return jsonify(result)


# -------------------------------------------------------------------
# Training – Exercises
# -------------------------------------------------------------------

from padel_app.serializers.training import serialize_exercise, serialize_exercise_group
from padel_app.services.training_service import (
    get_exercises_for_coach,
    get_exercise_for_coach,
    create_exercise_service,
    update_exercise_service,
    delete_exercise_service,
    get_exercise_groups_for_coach,
    create_exercise_group_service,
    update_exercise_group_service,
    delete_exercise_group_service,
    confirm_training_service,
)


@bp.get("/exercises")
@jwt_required()
def exercises():
    coach = require_coach()
    return jsonify([serialize_exercise(ex) for ex in get_exercises_for_coach(coach)])


@bp.get("/exercises/<int:exercise_id>")
@jwt_required()
def exercise_detail(exercise_id):
    coach = require_coach()
    return jsonify(serialize_exercise(get_exercise_for_coach(coach, exercise_id)))


@bp.post("/exercises")
@jwt_required()
def create_exercise():
    coach = require_coach()
    data = request.get_json() or {}
    exercise = create_exercise_service(coach, data)
    return jsonify(serialize_exercise(exercise)), 201


@bp.put("/exercises/<int:exercise_id>")
@jwt_required()
def update_exercise(exercise_id):
    coach = require_coach()
    data = request.get_json() or {}
    exercise = update_exercise_service(exercise_id, coach, data)
    return jsonify(serialize_exercise(exercise))


@bp.delete("/exercises/<int:exercise_id>")
@jwt_required()
def delete_exercise(exercise_id):
    coach = require_coach()
    delete_exercise_service(exercise_id, coach)
    return "", 204


# -------------------------------------------------------------------
# Training – Exercise Groups
# -------------------------------------------------------------------

@bp.get("/exercise-groups")
@jwt_required()
def exercise_groups():
    coach = require_coach()
    return jsonify([serialize_exercise_group(g) for g in get_exercise_groups_for_coach(coach)])


@bp.post("/exercise-groups")
@jwt_required()
def create_exercise_group():
    coach = require_coach()
    data = request.get_json() or {}
    group = create_exercise_group_service(coach, data)
    return jsonify(serialize_exercise_group(group)), 201


@bp.put("/exercise-groups/<int:group_id>")
@jwt_required()
def update_exercise_group(group_id):
    coach = require_coach()
    data = request.get_json() or {}
    group = update_exercise_group_service(group_id, coach, data)
    return jsonify(serialize_exercise_group(group))


@bp.delete("/exercise-groups/<int:group_id>")
@jwt_required()
def delete_exercise_group(group_id):
    coach = require_coach()
    delete_exercise_group_service(group_id, coach)
    return "", 204


# -------------------------------------------------------------------
# Training – Lesson Instance Training
# -------------------------------------------------------------------

@bp.post("/class_instance/training/confirm")
@jwt_required()
def confirm_training():
    # PAD-115: this route used to pass the body straight to the service without
    # ever resolving the caller, so any authenticated user could write a
    # training plan onto any coach's class by enumerating ids. All three checks
    # must run BEFORE the service: the Lesson-shaped body materializes an
    # instance on demand (RULES.md #1), and the service deletes the existing
    # plan before inserting — so a late guard would still leave a materialized
    # row behind and could wipe the owner's plan.
    data = request.get_json() or {}
    coach = require_coach()
    class_instance = data.get('classInstance') or {}
    require_owned_training_target(coach, class_instance)
    # Pass the validated ids on rather than the raw body: they come back as
    # deduped ints, and a repeated id used to reach the composite PK as a
    # duplicate insert (a 500) instead of being collapsed.
    exercise_ids = require_accessible_exercises(coach, data.get('exerciseIds'))

    training = confirm_training_service(class_instance, exercise_ids)
    return jsonify({
        "plannedExerciseIds": [str(t.exercise_id) for t in training],
    })


# -------------------------------------------------------------------
# Dashboard – manual notification for pending confirmations (PAD-78)
# -------------------------------------------------------------------
# NOTE: added at the end of the file (frontend_api.py is also touched by the
# open PR #54); import is local to keep the top-of-file import block untouched
# and minimise merge conflicts.

@bp.post("/dashboard/pending-confirmations/notify")
@jwt_required()
def notify_pending_confirmations_route():
    from padel_app.helpers.dashboard.pending import notify_pending_confirmations

    coach = current_coach()
    if coach is None:
        abort(403, "Only coaches can send confirmation reminders")

    result = notify_pending_confirmations(coach_id=coach.id)
    return jsonify(result)


@bp.post("/dashboard/needs-you/<item_id>/snooze")
@jwt_required()
def snooze_needs_you_item_route(item_id):
    """"Later" on an empty-seats card (dashboard.blocks rule 3c)."""
    from padel_app.helpers.dashboard.snooze import is_item_id, snooze_item

    coach = current_coach()
    if coach is None:
        abort(403, "Only coaches have a needs-you queue")
    if not is_item_id(item_id):
        abort(400, "Not a queue item id")

    until = snooze_item(coach_id=coach.id, item_id=item_id)
    return jsonify({"itemId": item_id, "snoozedUntil": until.isoformat()})


@bp.post("/block_return_questions/<int:message_id>/answer")
@jwt_required()
def answer_block_return_question(message_id):
    """calendar.student-blockers rule 28 (the owner's words of 20 Dec 2026): the coach's Yes or No on the question
    about a student's block marks. Body ``{answer: "yes" | "no"}``; the coach's own question only (403)."""
    from padel_app.services.block_return_question import QuestionRefused, answer

    user = current_user()
    if not getattr(user, "coach", None):
        abort(403)
    value = (request.get_json(silent=True) or {}).get("answer")
    if value not in ("yes", "no"):
        abort(400, "answer must be yes or no")
    try:
        return jsonify(answer(message_id, user.id, value == "yes"))
    except QuestionRefused as exc:
        return jsonify({"error": exc.code}), exc.status
