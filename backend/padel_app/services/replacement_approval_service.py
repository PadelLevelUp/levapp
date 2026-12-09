"""
Semi-automatic replacement approval service.

In semi-automatic mode (`NotificationConfig.invitation_mode == "semi_automatic"`)
the invitation engine asks the coach for approval before sending replacement
invitations. Each vacancy gets a ReplacementApprovalPrompt showing who declined
and the FULL ordered invite queue; prompts created in one shot (e.g. one
confirm-presences call) share a bundle_id and are delivered as ONE message in
the coach's Assistant conversation. The bundle is the unit of decision.

Public API
----------
- get_or_create_assistant_user()
- compute_full_invite_queue(vacancy, instance, coach_id, config)
- create_approval_prompts(vacancies, instance, coach_id, config, *, now=None)
- respond_to_approval(bundle_id, action, coach_id, *, now=None)
"""

from __future__ import annotations

import uuid
from collections import Counter
from datetime import datetime

from sqlalchemy import event, inspect
from sqlalchemy.orm import Session

from padel_app.models import Vacancy
from padel_app.sql_db import db
from padel_app.realtime import publish
from padel_app.services.conversation_access import message_recipient_ids
from padel_app.utils.dates import utc_to_wall_naive, utcnow_naive
from padel_app.utils.push_notifications import send_push_notification

ASSISTANT_USERNAME = "levelup-assistant"
ASSISTANT_NAME = "LevelUp Assistant"

VALID_ACTIONS = ("yes_now", "yes_at_window", "dismiss")


# ---------------------------------------------------------------------------
# Assistant user / conversation helpers
# ---------------------------------------------------------------------------

def get_or_create_assistant_user():
    """Dedicated system user that owns the Assistant conversations.

    MUST stay status="disabled" so GET /api/app/users (which filters
    status="active") never lists it.
    """
    from padel_app.models import User

    user = User.query.filter_by(username=ASSISTANT_USERNAME).first()
    if user is None:
        user = User(
            name=ASSISTANT_NAME,
            username=ASSISTANT_USERNAME,
            status="disabled",
            password=None,
        )
        db.session.add(user)
        # flush (not commit) so the user is created in the SAME transaction as
        # the prompts/conversation/message — the caller owns the commit, keeping
        # the whole bundle atomic (no orphaned prompts if a later step fails).
        db.session.flush()
    return user


def _get_or_create_assistant_conversation(coach_user_id: int):
    """Return (conversation, assistant_user) for the coach's Assistant
    conversation, creating both atomically when missing."""
    from padel_app.models import Conversation

    assistant = get_or_create_assistant_user()
    # PAD-411: race-safe; flush only — the caller (create_approval_prompts) commits once at
    # the end so prompts + conversation + message persist atomically.
    conv = Conversation.get_or_insert([assistant.id, coach_user_id])
    return conv, assistant


# ---------------------------------------------------------------------------
# Invite queue snapshot
# ---------------------------------------------------------------------------

def compute_full_invite_queue(vacancy, instance, coach_id: int, config) -> list[dict]:
    """
    Full ordered invite queue for a vacancy: all eligible candidates across
    ALL rounds/groups, in the exact order the engine would invite them,
    deduplicated by player (first occurrence wins).

    Exactness principle: this list is exactly the set of players who may
    receive invitations for this vacancy (eligibility is recomputed at send
    time with the same rules).
    """
    # PAD-196: the waves, their order and the dedupe live in
    # `ordered_invite_rounds` — the same function the "Understand invites"
    # simulation reads, so the prompt and the tutorial are one list
    # (notifications.invite-simulation rule 5).
    from padel_app.services.notification_service import (
        _serialize_cp_for_group,
        _waiting_list_candidates,
        ordered_invite_rounds,
    )

    # PAD-446 (semi-auto-approval rule 5): the waiting list is group 0 and heads the queue; their
    # offer keeps them out of every later round, so they are listed once, here.
    queue: list[dict] = [
        {**_serialize_cp_for_group(cp), "roundNumber": 0, "fromWaitingList": True}
        for _entry, cp in _waiting_list_candidates(vacancy, instance, coach_id, config, dry_run=True)
    ]
    asked_first = {int(row["id"]) for row in queue}
    for number, _kind, _rules, cps in ordered_invite_rounds(
        vacancy, instance, coach_id, config
    ):
        for cp in cps:
            if cp.player_id not in asked_first:
                queue.append({**_serialize_cp_for_group(cp), "roundNumber": number})
    return queue


# ---------------------------------------------------------------------------
# Prompt creation
# ---------------------------------------------------------------------------

def _player_name(player_id: int | None) -> str | None:
    if not player_id:
        return None
    from padel_app.models import Player

    player = Player.query.get(player_id)
    return player.user.name if player and player.user else None


#: PAD-661 (semi-auto-approval rule 4b): the engine stages that are NOT a reason nobody is
#: suggested — a student already in the class, the departing one, and one who IS invited. Every
#: other ``CANDIDATE_STAGES`` entry counts, in that tuple's order.
_NOT_A_REASON = frozenset({"departing_player", "already_enrolled", "invited"})


def empty_queue_reasons(vacancy, instance, coach_id: int, config) -> list[dict]:
    """Why the engine suggests nobody for ``vacancy`` (rule 4b, PAD-661): the roster evaluated
    against the LOOSEST wave, counted by the first stage that dropped each student, in
    ``CANDIDATE_STAGES`` order, zero counts left out. Called only for an empty queue."""
    from padel_app.services.notification_service import (
        CANDIDATE_STAGES,
        evaluate_candidates,
        invitation_waves,
    )

    waves = invitation_waves(config)
    if not waves:
        return []
    number, kind, _rules = waves[-1]
    verdicts = evaluate_candidates(vacancy, instance, coach_id, config, wave=(kind, number))
    counts = Counter(v.stage for v in verdicts)
    return [
        {"stage": stage, "count": counts[stage]}
        for stage in CANDIDATE_STAGES
        if stage not in _NOT_A_REASON and counts.get(stage)
    ]


def _vacancy_payload(vacancy, queue: list[dict], wl_player_id, instance, coach_id: int, config) -> dict:
    """One bundle entry (rule 4, PAD-574): a freed spot names the student; a never-filled spot
    (``original_player_id`` NULL) is ``openSpot`` with no name; ``side`` is what the spot asks for
    first, so a card can label a group of open spots. An empty queue carries ``emptyQueueReasons``
    (rule 4b, PAD-661); a non-empty one carries no such key."""
    payload = {
        "vacancyId": vacancy.id,
        "declinedPlayerId": vacancy.original_player_id,
        "declinedPlayerName": _player_name(vacancy.original_player_id),
        "openSpot": vacancy.original_player_id is None,
        "side": vacancy.side,
        "queue": queue,
        "waitingListPlayerId": wl_player_id,
        "waitingListPlayerName": _player_name(wl_player_id),
    }
    if not queue:
        payload["emptyQueueReasons"] = empty_queue_reasons(vacancy, instance, coach_id, config)
    return payload


#: PAD-940 (semi-auto-approval rule 4): the persisted prompt's words, in the coach's locale.
PROMPT_WORDS = {
    "pt": {"open": "Vaga por preencher.", "freed": "Vaga libertada por {name}.", "someone": "um aluno",
           "queue": " Fila de convites: {names}.", "empty": " Sem substitutos elegíveis.",
           "ask": "Enviar convites de substituição?"},
    "en": {"open": "Open spot.", "freed": "Spot freed by {name}.", "someone": "a player",
           "queue": " Invite queue: {names}.", "empty": " No eligible replacements found.",
           "ask": "Send replacement invitations?"},
}


def _coach_user_locale(coach_user_id: int | None) -> str:
    """The coach's locale by the same rule as ``message_text._resolve_locale``: pt unless English."""
    from padel_app.models.users import User

    user = db.session.get(User, coach_user_id) if coach_user_id else None
    lang = getattr(user, "language", None)
    return "en" if lang and not lang.startswith("pt") else "pt"


def _build_prompt_text(vacancies_payload: list[dict], coach_user_id: int | None = None) -> str:
    """The prompt text. PAD-683 (players.nickname rule 9c): it lives in the coach's private
    Assistant conversation and is pushed to the coach alone, so a student is named by the coach's
    display name; the payload's ``declinedPlayerName`` stays the real name (the client resolves it).
    PAD-940: in the coach's locale."""
    from padel_app.services.player_service import coach_display_name

    words = PROMPT_WORDS[_coach_user_locale(coach_user_id)]
    parts = []
    for v in vacancies_payload:
        queue_names = ", ".join(e.get("displayName") or e["name"] for e in v.get("queue", []))
        # PAD-574 (rule 4): a never-filled spot is not a decline.
        if v.get("openSpot"):
            part = words["open"]
        else:
            declined = coach_display_name(
                coach_user_id, v.get("declinedPlayerId"), v.get("declinedPlayerName")
            )
            part = words["freed"].format(name=declined or words["someone"])
        if queue_names:
            part += words["queue"].format(names=queue_names)
        else:
            part += words["empty"]
        # PAD-446: nobody is added directly any more; the waiting list heads the queue above.
        parts.append(part)
    parts.append(words["ask"])
    return " ".join(parts)


def create_approval_prompts(
    vacancies: list,
    instance,
    coach_id: int,
    config,
    *,
    now: datetime | None = None,
) -> dict | None:
    """
    Create one ReplacementApprovalPrompt per vacancy (idempotent — vacancies
    that already have a prompt are skipped) sharing a single bundle_id, and
    persist the bundle as ONE message in the coach's Assistant conversation.

    Returns the serialized bundle dict (same shape as the message
    msg_metadata), or the existing bundle when nothing new was created.
    """
    from padel_app.models import Coach, Message
    from padel_app.models.replacement_approval_prompt import ReplacementApprovalPrompt
    from padel_app.utils.fire_time import compute_invite_start_dt as _compute_invite_start_dt
    from padel_app.serializers.message import serialize_message

    existing_prompts = []
    new_vacancies = []
    for vacancy in vacancies:
        prompt = ReplacementApprovalPrompt.query.filter_by(
            vacancy_id=vacancy.id
        ).first()
        if prompt is not None:
            existing_prompts.append(prompt)
        else:
            new_vacancies.append(vacancy)

    if not new_vacancies:
        # Idempotent: nothing new to ask — return the existing bundle.
        for prompt in existing_prompts:
            if prompt.message_id:
                msg = Message.query.get(prompt.message_id)
                if msg and msg.msg_metadata:
                    return msg.msg_metadata
        return None

    coach = Coach.query.get(coach_id)
    coach_user_id = coach.user_id if coach else None

    window_open_dt = _compute_invite_start_dt(
        instance, config.get_invitation_start_timing()
    )

    bundle_id = str(uuid.uuid4())
    prompts = []
    vacancies_payload = []
    for vacancy in new_vacancies:
        queue = compute_full_invite_queue(vacancy, instance, coach_id, config)

        # PAD-446 (rule 5): nobody is placed without an invitation any more; the waiting list is in
        # the queue (fromWaitingList). Null tells older builds "no disclosure".
        wl_player_id = None

        prompt = ReplacementApprovalPrompt(
            coach_id=coach_id,
            vacancy_id=vacancy.id,
            bundle_id=bundle_id,
            declined_player_id=vacancy.original_player_id,
            queue_snapshot=queue,
            waiting_list_player_id=wl_player_id,
            status="pending",
        )
        db.session.add(prompt)
        prompts.append(prompt)

        vacancies_payload.append(_vacancy_payload(vacancy, queue, wl_player_id, instance, coach_id, config))

    db.session.flush()
    return _post_bundle(bundle_id, instance, coach_user_id, window_open_dt, vacancies_payload, prompts)


def create_vacancy_approval_prompt(vacancy_id: int, coach_id: int) -> dict | None:
    """PAD-733 / PAD-764 (invitations rule 1b): the ``approval_now_<instance>_<vacancy>`` job. Asks
    about its own vacancy, if it is still open and pending approval; ``create_approval_prompts``
    skips a vacancy that already has a prompt, so a second run asks nothing. One vacancy per job, so
    two jobs running side by side never ask about the same spot."""
    from padel_app.models import Vacancy
    from padel_app.services.notification_service import get_or_create_config

    vacancy = db.session.get(Vacancy, vacancy_id)
    if vacancy is None or vacancy.status != "open" or vacancy.approval_status != "pending":
        return None
    from padel_app.services.engine_switch import engine_for

    if vacancy.lesson_instance is not None and engine_for(vacancy.lesson_instance) == "new":
        return None                                      # rule 18 (CONFIG-81): the engine asks for its own
    return create_approval_prompts(
        [vacancy], vacancy.lesson_instance, coach_id, get_or_create_config(coach_id)
    )


def _post_bundle(bundle_id, instance, coach_user_id, window_open_dt, vacancies_payload, prompts) -> dict:
    """Persist ``vacancies_payload`` as ONE approval message in the coach's Assistant conversation
    (rule 6), point ``prompts`` at it, and commit: the prompts' writes and the message land in the
    caller's one commit. The push and the live event go out after it."""
    from padel_app.models import Message
    from padel_app.serializers.message import serialize_message

    bundle = {
        "bundleId": bundle_id,
        "lessonInstanceId": instance.id,
        # PAD-256: a UTC instant, sent on the club's wall clock like class times.
        "windowOpenAt": utc_to_wall_naive(window_open_dt).isoformat() if window_open_dt else None,
        "responded": False,
        "vacancies": vacancies_payload,
    }

    if coach_user_id:
        conv, assistant = _get_or_create_assistant_conversation(coach_user_id)
        text = _build_prompt_text(vacancies_payload, coach_user_id)
        msg = Message(
            text=text,
            sender_id=assistant.id,
            conversation_id=conv.id,
            message_type="replacement_approval",
            msg_metadata=bundle,
        )
        db.session.add(msg)
        db.session.flush()
        for prompt in prompts:
            prompt.message_id = msg.id
        db.session.commit()

        # The assistant conversation holds the coach and the assistant user —
        # this prompt is addressed to them and nobody else (B-004).
        publish(
            {"type": "message_created", "payload": serialize_message(msg, None)},
            message_recipient_ids(msg),
        )
        # Push to the COACH (the recipient of the approval request)
        from padel_app.services.push_titles import coach_push_title  # PAD-940 (push rule 14a)

        send_push_notification(
            user_id=coach_user_id,
            title=coach_push_title("replacement_approval", _coach_user_locale(coach_user_id)),
            body=text[:100],
            url=f"/messages/{conv.id}",
        )
    else:
        db.session.commit()

    return bundle


# ---------------------------------------------------------------------------
# Coach decision
# ---------------------------------------------------------------------------

def respond_to_approval(
    bundle_id: str,
    action: str,
    coach_id: int,
    *,
    now: datetime | None = None,
    removed=(),
) -> dict:
    """
    Apply the coach's decision to every prompt in a bundle. A new-engine request id
    (``"<session>:<time>:<hash>"``) is the engine's own request (PAD-919): it goes to
    ``engine_approval.respond``, with ``removed`` the students the coach took out.

    action: "yes_now" | "yes_at_window" | "dismiss"

    Per-vacancy results: "approved_now" | "approved_at_window" | "dismissed"
    | "stale" (vacancy filled/expired or prompt already decided — no-op).
    """
    from flask import abort

    from padel_app.services import engine_approval

    if engine_approval.is_request_id(bundle_id):
        return engine_approval.respond(bundle_id, action, coach_id, removed, now=now)

    from padel_app.models import Message
    from padel_app.models.replacement_approval_prompt import ReplacementApprovalPrompt
    from padel_app.utils.fire_time import compute_invite_start_dt as _compute_invite_start_dt
    from padel_app.serializers.message import serialize_message
    from padel_app.services.notification_service import (
        get_or_create_config,
        trigger_invitations,
    )

    if action not in VALID_ACTIONS:
        abort(400, "action must be one of: yes_now, yes_at_window, dismiss")

    prompts = ReplacementApprovalPrompt.query.filter_by(bundle_id=bundle_id).all()
    if not prompts:
        # PAD-545: a recompute moved this bundle's prompts to a newer bundle. The old message's
        # buttons decide nothing and say so (every vacancy "stale"), instead of a 404.
        superseded = _superseded_bundle(bundle_id, coach_id)
        if superseded is None:
            abort(404, "Approval bundle not found")
        return {"action": action, "superseded": True, "vacancies": [
            {"vacancyId": v.get("vacancyId"), "result": "stale"} for v in superseded.get("vacancies", [])
        ]}
    if any(p.coach_id != coach_id for p in prompts):
        abort(403, "Not authorized")
    # One order for every multi-vacancy locker (recompute too): ascending vacancy id.
    prompts.sort(key=lambda p: p.vacancy_id or 0)

    _now = now or utcnow_naive()
    config = get_or_create_config(coach_id)

    results = []
    instances_to_trigger = {}
    for prompt in prompts:
        # PAD-545 (rule 12): the engine's one lock order starts with the vacancy. Lock it, then
        # re-read the prompt: a recompute that committed first moved the prompt to a newer bundle,
        # and this decision is then a no-op for it.
        vacancy = (
            Vacancy.query.filter_by(id=prompt.vacancy_id).with_for_update().populate_existing().first()
            if prompt.vacancy_id is not None else None
        )
        db.session.refresh(prompt)
        instance = vacancy.lesson_instance if vacancy else None
        if prompt.bundle_id != bundle_id:
            results.append({"vacancyId": prompt.vacancy_id, "result": "stale"})
            continue

        is_stale = (
            prompt.status != "pending"
            or vacancy is None
            or vacancy.status != "open"
            or instance is None
            or instance.start_datetime <= utc_to_wall_naive(_now)  # PAD-256: on the club's clock
        )
        if is_stale:
            # No-op decision; mark still-pending prompts whose vacancy closed.
            if prompt.status == "pending":
                prompt.status = "stale"
                prompt.decided_at = _now
            results.append({"vacancyId": prompt.vacancy_id, "result": "stale"})
            continue

        if action == "dismiss":
            # The engine never sends for this vacancy on its own, and the vacancy REMAINS OPEN for
            # the manual flow. PAD-545 (rule 12): the coach can bring it back only by recomputing
            # the suggestions from the class.
            vacancy.approval_status = "dismissed"
            prompt.status = "dismissed"
            prompt.decided_at = _now
            results.append({"vacancyId": vacancy.id, "result": "dismissed"})
            continue

        window_open_dt = _compute_invite_start_dt(
            instance, config.get_invitation_start_timing()
        )
        window_already_open = window_open_dt is None or _now >= window_open_dt

        if action == "yes_now" or (action == "yes_at_window" and window_already_open):
            # "Yes, at window" with the window already open executes as yes_now.
            vacancy.approval_status = "approved"
            prompt.status = "approved"
            prompt.decided_at = _now
            instances_to_trigger[instance.id] = instance
            results.append({"vacancyId": vacancy.id, "result": "approved_now"})
        else:  # yes_at_window, window not open yet
            vacancy.approval_status = "approved"
            vacancy.invite_not_before = window_open_dt
            prompt.status = "approved"
            prompt.decided_at = _now
            results.append({"vacancyId": vacancy.id, "result": "approved_at_window"})

    db.session.commit()

    # Mark the persisted assistant message as responded
    # #573 review: only the prompts still on THIS bundle. A recompute that committed while this
    # answer waited moved some prompts to a new bundle and a new message; marking that message
    # answered would leave the coach a pending vacancy behind an "answered" card.
    message_ids = {p.message_id for p in prompts if p.message_id and p.bundle_id == bundle_id}
    for message_id in message_ids:
        msg = Message.query.get(message_id)
        if msg and msg.msg_metadata is not None:
            msg.msg_metadata = {
                **msg.msg_metadata,
                "responded": True,
                "response": action,
                "decidedAt": _now.isoformat(),
            }
            msg.save()
            publish(
                {"type": "message_edited", "payload": serialize_message(msg, None)},
                message_recipient_ids(msg),
            )

    # Send invitations once per instance (not per vacancy)
    for instance in instances_to_trigger.values():
        trigger_invitations(instance, coach_id, now=now)

    return {"action": action, "vacancies": results}


# ---------------------------------------------------------------------------
# PAD-765 (rule 11): a spot that fills or expires resolves its prompt at once
# ---------------------------------------------------------------------------

def resolve_prompts_for(vacancy, *, session=None, now: datetime | None = None) -> None:
    """Mark ``vacancy``'s pending prompt ``stale`` and its Assistant message's entry
    ``resolved: <filled|expired>`` (rule 11). A prompt no longer pending (decided, or released by
    a mode switch) is left as it is. The live edit of the message goes out after the commit."""
    from padel_app.models import Message
    from padel_app.models.replacement_approval_prompt import ReplacementApprovalPrompt
    from padel_app.serializers.message import serialize_message
    from padel_app.tools.after_commit import on_commit

    session = session or db.session
    prompts = (
        session.query(ReplacementApprovalPrompt)
        .filter_by(vacancy_id=vacancy.id, status="pending")
        .all()
    )
    for prompt in prompts:
        prompt.status = "stale"
        prompt.decided_at = now or utcnow_naive()
        msg = session.get(Message, prompt.message_id) if prompt.message_id else None
        if msg is None or not msg.msg_metadata:
            continue
        msg.msg_metadata = {
            **msg.msg_metadata,
            "vacancies": [
                {**v, "resolved": vacancy.status} if v.get("vacancyId") == vacancy.id else v
                for v in msg.msg_metadata.get("vacancies", [])
            ],
        }
        edited = {"type": "message_edited", "payload": serialize_message(msg, None)}
        recipients = message_recipient_ids(msg)
        on_commit(lambda edited=edited, recipients=recipients: publish(edited, recipients))


@event.listens_for(Session, "before_flush")
def _resolve_prompts_of_closed_spots(session, _flush_context, _instances) -> None:
    """Rule 11 (PAD-765): the one place a prompt goes stale when its spot leaves ``open``. Every
    route that fills or expires a vacancy flushes that status change, so this sees them all; the
    old lazy marking in ``respond_to_approval`` stays for prompts older than this listener."""
    closed = []
    for obj in session.dirty:
        if not isinstance(obj, Vacancy) or obj.status == "open":
            continue
        # Any change to a non-open status counts: on a row expired by an earlier commit the old
        # value was never loaded, so the history cannot say it was "open". Only pending prompts
        # are touched, so a spot that was already closed changes nothing.
        if inspect(obj).attrs.status.history.has_changes():
            closed.append(obj)
    if not closed:
        return
    with session.no_autoflush:
        for vacancy in closed:
            resolve_prompts_for(vacancy, session=session)


def resolve_orphaned_prompts(now: datetime | None = None) -> int:
    """Rule 11 (PAD-780): a pending prompt whose spot closed without the listener seeing it (rows
    closed before PAD-765) is resolved by the invitation tick, the same way. Commits; returns how
    many prompts it resolved. One commit per spot, like the tick's own loop (#526 review item 6): a
    spot that fails rolls back alone, is logged, and the next tick tries it again."""
    from flask import current_app

    from padel_app.models.replacement_approval_prompt import ReplacementApprovalPrompt

    counts = Counter(
        vacancy_id for (vacancy_id,) in (
            db.session.query(ReplacementApprovalPrompt.vacancy_id)
            .join(Vacancy, ReplacementApprovalPrompt.vacancy_id == Vacancy.id)
            .filter(ReplacementApprovalPrompt.status == "pending", Vacancy.status != "open")
            .all()
        )
    )
    resolved = 0
    for vacancy_id in sorted(counts):
        try:
            resolve_prompts_for(db.session.get(Vacancy, vacancy_id), now=now)
            db.session.commit()
            resolved += counts[vacancy_id]
        except Exception:  # noqa: BLE001 — logged, the next tick retries
            db.session.rollback()
            current_app.logger.exception("orphaned approval prompts: vacancy %s failed", vacancy_id)
    return resolved


# ---------------------------------------------------------------------------
# PAD-545 / PAD-542: the class's suggestions, and recomputing them
# ---------------------------------------------------------------------------

def _superseded_bundle(bundle_id: str, coach_id: int) -> dict | None:
    """The metadata of a bundle a recompute replaced, if this coach's Assistant conversation holds it."""
    from padel_app.models import Coach, Message

    coach = Coach.query.get(coach_id)
    if coach is None:
        return None
    conv, _assistant = _get_or_create_assistant_conversation(coach.user_id)
    for msg in Message.query.filter_by(conversation_id=conv.id, message_type="replacement_approval").all():
        if (msg.msg_metadata or {}).get("bundleId") == bundle_id:
            return msg.msg_metadata
    return None


def _coached_instance(instance_id: int, coach_id: int):
    from flask import abort

    from padel_app.models import LessonInstance
    from padel_app.services.lesson_service import coach_instance_ids

    instance = LessonInstance.query.get(instance_id)
    if instance is None:
        abort(404, "Class not found")
    if instance.id not in set(coach_instance_ids(coach_id)):
        abort(403, "Not authorized")
    return instance


def instance_suggestions(instance_id: int, coach_id: int) -> dict:
    """What the class view shows about semi-automatic suggestions (rule 12).

    ``{"state": "pending", "bundles": [...], "bundle": bundles[0]}`` — decisions are waiting: every
    pending bundle of the class, oldest spot first (PAD-765), each listing only its spots still
    open and pending, with the queue computed now (rule 12b); ``bundle`` is for older builds;
    ``{"state": "dismissed"}`` — the coach ignored them and can recompute;
    ``{"state": "none"}`` — nothing to suggest (no open vacancy awaiting a decision).
    Each answer carries ``semiAutomatic`` (PAD-542: the class view's loader is for that mode).
    """
    from padel_app.models import Message
    from padel_app.models.replacement_approval_prompt import ReplacementApprovalPrompt

    from padel_app.services.notification_service import _is_semi_auto, get_or_create_config

    instance = _coached_instance(instance_id, coach_id)
    from padel_app.services import engine_approval, engine_simulation
    if engine_simulation.is_new_engine_session(instance):          # PAD-919: the engine's request
        return engine_approval.state(instance, coach_id)
    config = get_or_create_config(coach_id)
    # PAD-542: the class view shows "preparing suggestions" only for a semi-automatic coach.
    semi = _is_semi_auto(config)
    vacancies = Vacancy.query.filter_by(lesson_instance_id=instance.id, status="open").all()
    pending = {v.id: v for v in vacancies if v.approval_status == "pending"}
    if pending:
        prompts = (
            ReplacementApprovalPrompt.query
            .filter(ReplacementApprovalPrompt.vacancy_id.in_(list(pending)),
                    ReplacementApprovalPrompt.status == "pending")
            .order_by(ReplacementApprovalPrompt.vacancy_id.asc())  # decline order
            .all()
        )
        bundles: dict[str, dict] = {}
        for prompt in prompts:
            msg = Message.query.get(prompt.message_id) if prompt.message_id else None
            meta = msg.msg_metadata if msg is not None else None
            if not meta or meta.get("bundleId") != prompt.bundle_id:
                continue
            bundle = bundles.setdefault(prompt.bundle_id, {**meta, "vacancies": []})
            vacancy = pending[prompt.vacancy_id]
            queue = compute_full_invite_queue(vacancy, instance, coach_id, config)
            bundle["vacancies"].append(_vacancy_payload(vacancy, queue, None, instance, coach_id, config))
        if bundles:
            ordered = list(bundles.values())
            return {"state": "pending", "bundles": ordered, "bundle": ordered[0], "semiAutomatic": semi}
    if any(v.approval_status == "dismissed" for v in vacancies):
        return {"state": "dismissed", "semiAutomatic": semi}
    return {"state": "none", "semiAutomatic": semi}


def recompute_suggestions(instance_id: int, coach_id: int, *, now: datetime | None = None) -> dict:
    """PAD-545 (rule 12): build the class's suggestions again from its state NOW, and ask again.

    Every open vacancy of the class still awaiting a decision (``pending``) or ignored by the coach
    (``dismissed``) is locked (the engine's lock order starts with the vacancy), set back to
    ``pending``, and its one prompt is moved to a NEW bundle with a freshly computed queue; one new
    message carries that bundle to the Assistant conversation. All of it is one commit. Nothing is
    sent: the coach decides on the new bundle. An older message's buttons then answer "stale"
    (``respond_to_approval``), so a list computed before cannot be approved.

    Returns ``{"state": "pending", "bundle": ...}``, or ``{"state": "none"}`` when no open vacancy
    awaits a decision.
    """
    from flask import abort

    from padel_app.models import Coach
    from padel_app.models.replacement_approval_prompt import ReplacementApprovalPrompt
    from padel_app.utils.fire_time import compute_invite_start_dt as _compute_invite_start_dt
    from padel_app.services.notification_service import _instance_is_over, get_or_create_config

    instance = _coached_instance(instance_id, coach_id)
    _now = now or utcnow_naive()
    from padel_app.services import engine_approval, engine_simulation
    if engine_simulation.is_new_engine_session(instance):          # PAD-919: ask the engine again
        return engine_approval.recompute(instance, coach_id, now=_now)
    if _instance_is_over(instance, _now):
        abort(409, "The class is over")
    # #573 review: suggestions are a semi-automatic mode's; an automatic coach has nothing to ask.
    from padel_app.services.notification_service import _is_semi_auto
    if not _is_semi_auto(get_or_create_config(coach_id)):
        abort(409, "Suggestions are for the semi-automatic mode")

    vacancies = (
        Vacancy.query
        .filter(Vacancy.lesson_instance_id == instance.id, Vacancy.status == "open",
                Vacancy.approval_status.in_(("pending", "dismissed")))
        .order_by(Vacancy.id.asc())
        .with_for_update()
        .populate_existing()
        .all()
    )
    if not vacancies:
        db.session.commit()  # release the locks; nothing was written
        return {"state": "none"}

    config = get_or_create_config(coach_id)
    coach = Coach.query.get(coach_id)
    window_open_dt = _compute_invite_start_dt(instance, config.get_invitation_start_timing())
    bundle_id = str(uuid.uuid4())
    prompts, payload = [], []
    for vacancy in vacancies:
        vacancy.approval_status = "pending"
        queue = compute_full_invite_queue(vacancy, instance, coach_id, config)
        prompt = ReplacementApprovalPrompt.query.filter_by(vacancy_id=vacancy.id).first()
        if prompt is None:
            prompt = ReplacementApprovalPrompt(coach_id=coach_id, vacancy_id=vacancy.id,
                                               declined_player_id=vacancy.original_player_id)
            db.session.add(prompt)
        prompt.bundle_id = bundle_id
        prompt.status = "pending"
        prompt.decided_at = None
        prompt.queue_snapshot = queue
        prompt.waiting_list_player_id = None
        prompts.append(prompt)
        payload.append(_vacancy_payload(vacancy, queue, None, instance, coach_id, config))
    db.session.flush()
    bundle = _post_bundle(bundle_id, instance, coach.user_id if coach else None, window_open_dt, payload, prompts)
    return {"state": "pending", "bundle": bundle}
