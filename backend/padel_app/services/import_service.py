"""
Bulk import service.

All functions are idempotent: they use find-or-create logic so re-running the
same rows produces no duplicates. Each function returns::

    {"imported": N, "errors": [{"row": i, "error": "..."}, ...]}

where ``imported`` counts newly created records and ``errors`` collects any
per-row failures so that a bad row never aborts the entire batch.
"""
from datetime import datetime, date

from padel_app.services.level_service import set_roster_level
from padel_app.utils.dates import utcnow_naive

from psycopg2.errors import UniqueViolation
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError

from padel_app.services.level_ladder import (
    is_unordered,
    next_display_order,
    normalize_display_orders,
)
from padel_app.services.evaluation_catalogue import NEW_SCALE
from padel_app.sql_db import db
from padel_app.models import (
    CoachLevel,
    CoachPlayerNote,
    EvaluationCategory,
    EvaluationEntry,
    User,
    Player,
    Association_CoachPlayer,
    Association_PlayerLesson,
    Presence,
    PlayerLevelHistory,
)
from padel_app.tools.request_adapter import JsonRequestAdapter
from padel_app.tools.username_tools import unique_placeholder_username
from padel_app.tools.calendar_tools import build_datetime, build_end_datetime
from padel_app.services.player_service import create_player_helper
from padel_app.services.lesson_service import (
    create_lesson_helper,
    get_or_materialize_instance,
)


# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------

def _apply_form(form, payload, element):
    fake_request = JsonRequestAdapter(payload, form)
    values = form.set_values(fake_request)
    element.update_with_dict(values)
    return element


def _ok(imported, errors, created_ids=None):
    result = {"imported": imported, "errors": errors}
    if created_ids is not None:
        result["created_ids"] = created_ids
    return result


def _row_email(row):
    """The row's email, trimmed and lower-cased, or None (import.confirm rule 5, PAD-633).

    A row without an email is a player without an email: the import never invents an
    address (it used to write ``first_second@email.com``, a real public mail domain)."""
    email = str(row.get("email") or "").strip().lower()
    return email or None


def _coerce_import_datetime(value):
    if isinstance(value, datetime):
        return value

    if isinstance(value, date):
        return datetime.combine(value, datetime.min.time())

    if value is None:
        return utcnow_naive()

    text = str(value).strip()
    if not text:
        return utcnow_naive()

    try:
        return datetime.strptime(text, "%Y-%m-%d")
    except ValueError:
        pass

    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return utcnow_naive()


# ---------------------------------------------------------------------------
# Coach levels
# ---------------------------------------------------------------------------

def bulk_create_coach_levels(rows, coach):
    """Find-or-create coach levels. Uniqueness key: (coach, code).

    Imported spreadsheets frequently have no ``display_order`` column. PAD-70:
    such rows must be appended to the bottom of the ladder in row order — the
    column default of 0 would otherwise make every imported level outrank the
    coach's explicitly ordered ones in the notification engine.
    """
    imported = 0
    errors = []
    created_ids = {"coach_levels": []}

    for i, row in enumerate(rows):
        try:
            code = row.get("code")
            if not code:
                errors.append({"row": i, "error": "Missing required field: code"})
                continue

            existing = (
                CoachLevel.query
                .filter_by(coach_id=coach.id, code=code)
                .first()
            )
            if existing:
                continue

            display_order = row.get("display_order")
            if is_unordered(display_order):
                display_order = next_display_order(coach.id)

            payload = {
                "code": code,
                "label": row.get("label"),
                "coach": coach.id,
                "display_order": display_order,
            }
            level = CoachLevel()
            _apply_form(level.get_create_form(), payload, level)
            level.create()
            created_ids["coach_levels"].append(level.id)
            imported += 1

        except Exception as e:
            db.session.rollback()
            errors.append({"row": i, "data": row, "error": str(e)})

    if imported:
        normalize_display_orders(coach.id)
        db.session.commit()

    return _ok(imported, errors, created_ids)


# ---------------------------------------------------------------------------
# Evaluation categories
# ---------------------------------------------------------------------------

def bulk_create_evaluation_categories(rows, coach):
    """Find-or-create evaluation categories. Uniqueness key: (coach, name)."""
    imported = 0
    errors = []
    created_ids = {"evaluation_categories": []}

    for i, row in enumerate(rows):
        try:
            name = row.get("name")
            if not name:
                errors.append({"row": i, "error": "Missing required field: name"})
                continue

            existing = (
                EvaluationCategory.query
                .filter_by(coach_id=coach.id, name=name)
                .first()
            )
            if existing:
                continue

            # PAD-403 (evaluations.legacy-conversion rule 5): an imported legacy
            # category is 1-5 whatever the sheet says; no 1-10 category is created.
            payload = {
                "name": name,
                "scale_min": NEW_SCALE[0],
                "scale_max": NEW_SCALE[1],
                "coach": coach.id,
            }
            category = EvaluationCategory()
            _apply_form(category.get_create_form(), payload, category)
            category.create()
            created_ids["evaluation_categories"].append(category.id)
            imported += 1

        except Exception as e:
            db.session.rollback()
            errors.append({"row": i, "data": row, "error": str(e)})

    return _ok(imported, errors, created_ids)


# ---------------------------------------------------------------------------
# Players
# ---------------------------------------------------------------------------

def bulk_create_players(rows, coach, club, stream=False):
    """
    Find-or-create players.

    Identity (import.confirm rule 7, PAD-633): a row WITH an email is matched on it,
    case-insensitively; a row WITHOUT one always creates a new player whose email is
    NULL, as the add-player form does. A new User always gets a ``pending-…``
    placeholder username (rule 6, PAD-105): the student chooses one at activation.

    - If no user with that email exists (or the row has none) → create User + Player +
      Association_CoachPlayer via create_player_helper.
    - If a user with that email exists but has no Player record → create
      Player + Association_CoachPlayer.
    - If the user/player already exists and the coach↔player link already
      exists → skip (idempotent).
    - If the user/player exists but is not yet linked to this coach → create
      only the association.

    Level is matched by ``level_code`` against the coach's existing levels.

    When ``stream=True`` this becomes a generator that yields periodic progress
    dicts (``{"_progress": True, "done": i, "total": n}``) every
    ``_PROGRESS_EVERY`` rows and yields the final result dict last. This lets the
    confirm endpoint keep the connection alive during a large player import so
    the front gateway never returns a false 504. When ``stream=False`` (default)
    it returns the result dict directly, preserving the original API.
    """
    if stream:
        return _bulk_create_players_stream(rows, coach, club)
    # Drain the streaming generator, discarding progress, to reuse one codepath.
    result = None
    for step in _bulk_create_players_stream(rows, coach, club):
        if not (isinstance(step, dict) and step.get("_progress")):
            result = step
    return result


bulk_create_players.supports_progress = True

# Emit a progress event roughly every N rows during a streamed player import.
_PROGRESS_EVERY = 5


def _bulk_create_players_stream(rows, coach, club):
    imported = 0
    errors = []
    created_ids = {"users": [], "players": [], "coach_players": [], "player_level_history": []}

    levels_by_code = {lvl.code: lvl for lvl in coach.levels}
    total = len(rows)

    for i, row in enumerate(rows):
        if i % _PROGRESS_EVERY == 0:
            yield {"_progress": True, "done": i, "total": total}
        try:
            email = _row_email(row)

            level_code = row.get("level_code")
            level = levels_by_code.get(level_code) if level_code else None

            existing_user = (
                User.query.filter(func.lower(User.email) == email).first() if email else None
            )

            if existing_user:
                # Resolve or create the Player record for this user.
                player = existing_user.player
                if not player:
                    player = Player(user_id=existing_user.id)
                    player.create()
                    created_ids["players"].append(player.id)

                # Check if the coach↔player association already exists.
                rel = Association_CoachPlayer.query.filter_by(
                    coach_id=coach.id,
                    player_id=player.id,
                ).first()
                if rel:
                    continue  # Already fully linked — nothing to do.

                # Create only the missing association.
                rel_payload = {
                    "coach": coach.id,
                    "player": player.id,
                    "side": row.get("side"),
                    "notes": None,
                }
                rel = Association_CoachPlayer()
                _apply_form(rel.get_create_form(), rel_payload, rel)
                rel.create()
                created_ids["coach_players"].append(rel.id)

                # PAD-270: the one writer of a roster level also records history.
                plh = set_roster_level(rel, level.id if level else None)
                db.session.commit()
                if plh is not None:
                    created_ids["player_level_history"].append(plh.id)

            else:
                # Full creation: User + Player + Association_CoachPlayer, as the
                # add-player form creates them (PAD-105: placeholder username).
                payload = {
                    "coach": coach.id,
                    "level": level.id if level else None,
                    "side": row.get("side"),
                    "notes": None,
                    "user": {
                        "name": row.get("name"),
                        "email": email,
                        "phone": row.get("phone"),
                        "username": unique_placeholder_username(),
                    },
                }
                info = create_player_helper(payload)
                new_user = db.session.get(User, info["userId"])
                if new_user:
                    created_ids["users"].append(new_user.id)
                    if new_user.player:
                        created_ids["players"].append(new_user.player.id)
                        cp = Association_CoachPlayer.query.filter_by(
                            coach_id=coach.id, player_id=new_user.player.id
                        ).first()
                        if cp:
                            created_ids["coach_players"].append(cp.id)

            imported += 1

        except IntegrityError as e:
            db.session.rollback()
            if isinstance(e.orig, UniqueViolation) and "username" in str(e.orig):
                name = row.get("name", "Unknown")
                errors.append({"row": i, "error": f"Player '{name}' already exists with a different email — skipped."})
            else:
                errors.append({"row": i, "data": row, "error": str(e.orig)})
        except Exception as e:
            db.session.rollback()
            errors.append({"row": i, "data": row, "error": str(e)})

    yield _ok(imported, errors, created_ids)


# ---------------------------------------------------------------------------
# Lessons
# ---------------------------------------------------------------------------

def bulk_create_lessons(rows, coach, club):
    """
    Find-or-create lessons. Uniqueness key: (coach, title).

    ``day`` is expected to be a date string in YYYY-MM-DD format used as the
    lesson's anchor start date. ``start_time`` and ``end_time`` are HH:MM
    strings.
    """
    if club is None:
        return _ok(0, [{"error": "Coach has no associated club — cannot import classes"}])

    imported = 0
    errors = []
    created_ids = {"lessons": []}

    # Build an in-memory set of existing lesson titles for this coach.
    existing_titles = {rel.lesson.title for rel in coach.lessons_relations}

    for i, row in enumerate(rows):
        try:
            title = row.get("title")
            if not title:
                errors.append({"row": i, "error": "Missing required field: title"})
                continue

            if title in existing_titles:
                continue

            day = row.get("day")
            if not day:
                errors.append({"row": i, "error": "Missing required field: day"})
                continue
            # classes.create rule 8e: a row that ends at or before its start is refused, the rest go on.
            from padel_app.services.lesson_service import class_times_in_order

            if not class_times_in_order(row.get("start_time"), row.get("end_time")):
                errors.append({"row": i, "code": "end_before_start",
                               "error": "The end time must be after the start time."})
                continue

            payload = {
                "title": title,
                "type": row.get("type") or "academy",
                "status": "active",
                "is_recurring": row.get("is_recurring", False),
                "start_datetime": build_datetime(day, row.get("start_time")),
                "end_datetime": build_end_datetime(day, row.get("start_time"), row.get("end_time")),  # PAD-553
                "max_players": row.get("max_players") or 5,
                "color": row.get("color") or "#3B82F6",
                "club": club.id,
                "coach": coach.id,
            }
            created = create_lesson_helper(payload)
            # PAD-951 (import.confirm rule 12): an imported class starts with notifications off, like a class added
            # by hand. Set after the helper: its form layer drops a False boolean (PAD-729), so the payload cannot
            # carry it. Occurrences take the lesson's value when they are made.
            created.notifications_enabled = False
            created.save()
            # Look up the newly created lesson
            from padel_app.models import Lesson as LessonModel
            new_lesson = LessonModel.query.filter_by(title=title, club_id=club.id).first()
            if new_lesson:
                created_ids["lessons"].append(new_lesson.id)
            existing_titles.add(title)  # Prevent duplicate within the same batch.
            imported += 1

        except Exception as e:
            db.session.rollback()
            errors.append({"row": i, "data": row, "error": str(e)})

    return _ok(imported, errors, created_ids)


# ---------------------------------------------------------------------------
# Player↔lesson associations
# ---------------------------------------------------------------------------

def bulk_create_player_lesson_associations(rows, coach):
    """
    Find-or-create Association_PlayerLesson records.

    Uniqueness key: (lesson, player). Rows reference lesson by title and
    player by name — both are resolved within the coach's existing records.
    If either cannot be found the row is skipped and recorded as an error.
    """
    imported = 0
    errors = []
    created_ids = {"player_lessons": []}

    # Build lookups scoped to this coach.
    lessons_by_title = {}
    for rel in coach.lessons_relations:
        lessons_by_title.setdefault(rel.lesson.title, rel.lesson)

    players_by_name = {}
    for rel in coach.players_relations:
        players_by_name.setdefault(rel.player.user.name, rel.player)

    for i, row in enumerate(rows):
        try:
            lesson_title = row.get("lesson_title")
            player_name = row.get("player_name")

            lesson = lessons_by_title.get(lesson_title)
            if not lesson:
                errors.append({"row": i, "error": f"Lesson not found: {lesson_title!r}"})
                continue

            player = players_by_name.get(player_name)
            if not player:
                errors.append({"row": i, "error": f"Player not found: {player_name!r}"})
                continue

            existing = Association_PlayerLesson.query.filter_by(
                lesson_id=lesson.id,
                player_id=player.id,
            ).first()
            if existing:
                continue

            apl = Association_PlayerLesson(
                lesson_id=lesson.id,
                player_id=player.id,
            )
            apl.create()
            created_ids["player_lessons"].append(apl.id)
            imported += 1

        except Exception as e:
            db.session.rollback()
            errors.append({"row": i, "data": row, "error": str(e)})

    return _ok(imported, errors, created_ids)


# ---------------------------------------------------------------------------
# Presences
# ---------------------------------------------------------------------------

def bulk_create_presences(rows, coach):
    """
    Find-or-create Presence records.

    Uniqueness key: (lesson_instance, player). The lesson instance is
    materialised on demand for the given date (same logic as confirming
    presences in the app). If a presence already exists its status and
    justification are updated so the import is always idempotent.

    Row keys: lesson_title, date (YYYY-MM-DD), player_name, status,
    justification.
    """
    imported = 0
    errors = []
    created_ids = {"presences": []}

    lessons_by_title = {}
    for rel in coach.lessons_relations:
        lessons_by_title.setdefault(rel.lesson.title, rel.lesson)

    players_by_name = {}
    for rel in coach.players_relations:
        players_by_name.setdefault(rel.player.user.name, rel.player)

    for i, row in enumerate(rows):
        try:
            lesson_title = row.get("lesson_title")
            player_name = row.get("player_name")
            date_str = row.get("date")

            lesson = lessons_by_title.get(lesson_title)
            if not lesson:
                errors.append({"row": i, "error": f"Lesson not found: {lesson_title!r}"})
                continue

            player = players_by_name.get(player_name)
            if not player:
                errors.append({"row": i, "error": f"Player not found: {player_name!r}"})
                continue

            if not date_str:
                errors.append({"row": i, "error": "Missing required field: date"})
                continue

            date = datetime.strptime(date_str, "%Y-%m-%d").date()
            instance = get_or_materialize_instance(lesson, date)

            existing = Presence.query.filter_by(
                lesson_instance_id=instance.id,
                player_id=player.id,
            ).first()

            status = row.get("status") or None
            justification = row.get("justification") or None
            # PAD-381 (B-152): a justification belongs to an absence. A sheet row that
            # says "present" carries none, whatever its justification cell holds — the
            # same rule `lesson_service.add_presences` applies to the coach's own mark.
            if status == "present":
                justification = None

            if existing:
                # Update status/justification on re-import.
                existing.status = status
                existing.justification = justification
                existing.validated = True
                existing.save()
            else:
                # PAD-259 (classes.instance-enrollment rule 4): enrolled through
                # the single writer, then marked as the sheet says.
                from padel_app.services.lesson_service import enrol

                p = enrol(player.id, instance, "import", invited=True, confirmed=True, validated=True)
                p.status = status
                p.justification = justification
                # PAD-271 M5: an imported sheet is a confirmed answer recorded by the import.
                from padel_app.services.presence_response import record_response
                record_response(p, "confirmed", recorded_by="import")
                p.save()
                created_ids["presences"].append(p.id)

            imported += 1

        except Exception as e:
            db.session.rollback()
            errors.append({"row": i, "data": row, "error": str(e)})

    return _ok(imported, errors, created_ids)


# ---------------------------------------------------------------------------
# Evaluation entries
# ---------------------------------------------------------------------------

def _score_out_of_range(i, category_name, score):
    """D111 (PAD-403, evaluations.legacy-conversion): every category is 1-5 stars
    after the conversion, so an imported score outside 1-5 (an old 1-10 sheet) is
    a row error. Nothing is guessed and nothing is stored. ``code`` lets the web
    render the message in the coach's language."""
    if NEW_SCALE[0] <= score <= NEW_SCALE[1]:
        return None
    return {
        "row": i,
        "code": "score_out_of_range",
        "category": category_name,
        "value": score,
        "error": f"Score {score:g} for {category_name!r} is outside 1-5: scores are 1-5 stars, rescale the sheet",
    }


def bulk_create_evaluation_entries(rows, coach):
    """
    Create evaluation entries for one or more categories per row.

    Supports two formats:

    *Wide format* (default): player_name, date (YYYY-MM-DD), <category_name>: <score>, ...
    Every key that is not ``player_name`` or ``date`` is treated as a category
    name whose value is the numeric score. Blank / None values are skipped.

    *Normalized format* (AI output): player_name, date (YYYY-MM-DD), category_name, score
    Detected automatically when rows contain ``category_name`` and ``score`` keys.
    Each row produces exactly one entry.

    ``imported`` counts the number of rows that produced at least one new entry.
    """
    # PAD-363 (evaluations.records): imported scores are written by the one
    # writer, so the rows of one player and date share that day's record. The
    # form layer stays in front, as on the legacy endpoint.
    from padel_app.services.evaluation_record_service import append_entry

    imported = 0
    errors = []
    created_ids = {"evaluation_entries": []}

    # coach_player relations indexed by player display name.
    coach_players_by_name = {}
    for rel in coach.players_relations:
        coach_players_by_name.setdefault(rel.player.user.name, rel)

    categories_by_name = {c.name: c for c in coach.evaluation_categories}

    # Detect format from the first row.
    is_normalized = bool(rows) and ("category_name" in rows[0] and "score" in rows[0])

    reserved_keys = {"player_name", "date"}

    for i, row in enumerate(rows):
        try:
            player_name = row.get("player_name")
            coach_player = coach_players_by_name.get(player_name)
            if not coach_player:
                errors.append({"row": i, "error": f"Player not found: {player_name!r}"})
                continue

            evaluated_at = _coerce_import_datetime(row.get("date"))

            if is_normalized:
                category_name = row.get("category_name")
                value = row.get("score")

                if not category_name or value is None or value == "":
                    errors.append({"row": i, "error": "Missing category_name or score"})
                    continue

                category = categories_by_name.get(category_name)
                if not category:
                    errors.append({"row": i, "error": f"Category not found: {category_name!r}"})
                    continue

                try:
                    score = float(value)
                except (ValueError, TypeError):
                    errors.append({"row": i, "error": f"Invalid score: {value!r}"})
                    continue
                if (out_of_range := _score_out_of_range(i, category_name, score)):
                    errors.append(out_of_range)
                    continue

                ev_payload = {
                    "coach_player": coach_player.id,
                    "category": category.id,
                    "score": score,
                    "evaluated_at": evaluated_at,
                }
                entry = EvaluationEntry()
                _apply_form(entry.get_create_form(), ev_payload, entry)
                append_entry(entry)
                created_ids["evaluation_entries"].append(entry.id)
                imported += 1

            else:
                row_imported = 0
                for key, value in row.items():
                    if key in reserved_keys or value is None or value == "":
                        continue

                    category = categories_by_name.get(key)
                    if not category:
                        errors.append({"row": i, "error": f"Category not found: {key!r}"})
                        continue

                    try:
                        score = float(value)
                    except (ValueError, TypeError):
                        errors.append({"row": i, "error": f"Invalid score for {key!r}: {value!r}"})
                        continue
                    if (out_of_range := _score_out_of_range(i, key, score)):
                        errors.append(out_of_range)
                        continue

                    ev_payload = {
                        "coach_player": coach_player.id,
                        "category": category.id,
                        "score": score,
                        "evaluated_at": evaluated_at,
                    }
                    entry = EvaluationEntry()
                    _apply_form(entry.get_create_form(), ev_payload, entry)
                    append_entry(entry)
                    created_ids["evaluation_entries"].append(entry.id)
                    row_imported += 1

                if row_imported > 0:
                    imported += 1

        except Exception as e:
            db.session.rollback()
            errors.append({"row": i, "data": row, "error": str(e)})

    return _ok(imported, errors, created_ids)


# ---------------------------------------------------------------------------
# Coach player notes (strengths / weaknesses)
# ---------------------------------------------------------------------------

def bulk_create_coach_notes(rows, coach, note_type):
    """
    Find-or-create CoachPlayerNote records of a given type.

    ``note_type`` must be ``"strength"`` or ``"weakness"``.

    The AI returns one row per player with a comma-separated string in the
    key matching ``note_type`` (e.g. ``{"player_name": "Ana", "strengths":
    "Boa direita, boa mobilidade"}``). Each comma-separated item becomes one
    note. Duplicates (same coach_player + type + text) are silently skipped.
    """
    imported = 0
    errors = []
    created_ids = {"coach_notes": []}

    coach_players_by_name = {}
    for rel in coach.players_relations:
        coach_players_by_name.setdefault(rel.player.user.name, rel)

    # The column name in the AI row.
    col_by_type = {
        "strength": "strengths",
        "weakness": "weaknesses",
    }
    col = col_by_type.get(note_type, f"{note_type}s")

    for i, row in enumerate(rows):
        try:
            player_name = row.get("player_name")
            coach_player = coach_players_by_name.get(player_name)
            if not coach_player:
                errors.append({"row": i, "error": f"Player not found: {player_name!r}"})
                continue

            raw = (
                row.get(col)
                or row.get(note_type)
                or row.get(f"{note_type}s")
                or ""
            )
            texts = [t.strip() for t in str(raw).split(",") if t.strip()]
            if not texts:
                continue

            existing_texts = {
                n.text
                for n in coach_player.notes_list
                if n.type == note_type
            }

            row_imported = 0
            for text in texts:
                if text in existing_texts:
                    continue
                note = CoachPlayerNote()
                _apply_form(note.get_create_form(), {
                    "coach_player": coach_player.id,
                    "type": note_type,
                    "text": text,
                }, note)
                note.create()
                created_ids["coach_notes"].append(note.id)
                existing_texts.add(text)
                row_imported += 1

            if row_imported > 0:
                imported += 1

        except Exception as e:
            db.session.rollback()
            errors.append({"row": i, "data": row, "error": str(e)})

    return _ok(imported, errors, created_ids)


# ---------------------------------------------------------------------------
# Import history & revert
# ---------------------------------------------------------------------------

def get_import_history(coach):
    """Return all bulk imports for a coach, newest first."""
    import json
    from padel_app.models.bulk_import import BulkImport

    imports = (
        BulkImport.query
        .filter_by(coach_id=coach.id)
        .order_by(BulkImport.created_at.desc())
        .all()
    )

    result = []
    for imp in imports:
        summary = json.loads(imp.summary) if imp.summary else {}
        result.append({
            "id": imp.id,
            "created_at": imp.created_at.isoformat(),
            "filename": imp.filename,
            "status": imp.status,
            "summary": summary,
        })

    return result


def revert_import(import_id, coach):
    """
    Delete all records created by a specific bulk import.
    Returns a summary of what was deleted.
    """
    import json
    from padel_app.models.bulk_import import BulkImport

    bulk_import = BulkImport.query.filter_by(
        id=import_id, coach_id=coach.id
    ).first()

    if not bulk_import:
        return {"error": "Import not found"}, 404

    if bulk_import.status == "reverted":
        return {"error": "Import already reverted"}, 400

    record_ids = json.loads(bulk_import.record_ids) if bulk_import.record_ids else {}
    deleted = {}

    # Delete in reverse dependency order to avoid FK violations
    _delete_by_ids(CoachPlayerNote, record_ids.get("coach_notes", []), deleted, "coach_notes")
    # PAD-363: the records those entries leave empty go with them.
    from padel_app.services.evaluation_record_service import prune_empty_records

    _entry_ids = record_ids.get("evaluation_entries", [])
    _touched_links = [
        row[0] for row in
        EvaluationEntry.query.with_entities(EvaluationEntry.coach_player_id)
        .filter(EvaluationEntry.id.in_(_entry_ids)).distinct()
    ] if _entry_ids else []
    _delete_by_ids(EvaluationEntry, _entry_ids, deleted, "evaluation_entries")
    prune_empty_records(_touched_links, commit=False)  # the revert commits once, below
    _delete_by_ids(Presence, record_ids.get("presences", []), deleted, "presences")
    # import.revert rule 5: an onboarding history run lists the occurrences it created. Only those go; the
    # presences above went first so an instance never takes an unrecorded row with it by cascade.
    from padel_app.models.lesson_instances import LessonInstance

    _delete_by_ids(LessonInstance, record_ids.get("lesson_instances", []), deleted, "lesson_instances")
    _delete_by_ids(Association_PlayerLesson, record_ids.get("player_lessons", []), deleted, "player_lessons")
    _delete_by_ids(PlayerLevelHistory, record_ids.get("player_level_history", []), deleted, "player_level_history")
    # classes.class-requests rule 18 (PAD-360, #345 review F1): an imported student
    # can activate in place and ask for a class. The bulk deletes below run no ORM
    # hook and the database cascades the request away, so the holds go first.
    from padel_app.services.class_request_service import release_holds_of_players

    release_holds_of_players(record_ids.get("players", []))
    _delete_by_ids(Association_CoachPlayer, record_ids.get("coach_players", []), deleted, "coach_players")
    _delete_by_ids(Player, record_ids.get("players", []), deleted, "players")
    _delete_by_ids(User, record_ids.get("users", []), deleted, "users")

    from padel_app.models import Lesson as LessonModel
    _delete_by_ids(LessonModel, record_ids.get("lessons", []), deleted, "lessons")
    _delete_by_ids(EvaluationCategory, record_ids.get("evaluation_categories", []), deleted, "evaluation_categories")
    _delete_by_ids(CoachLevel, record_ids.get("coach_levels", []), deleted, "coach_levels")

    bulk_import.status = "reverted"
    db.session.commit()

    return {"deleted": deleted, "status": "reverted"}


def _delete_by_ids(model_class, ids, deleted_dict, key):
    """Delete records by IDs, collecting count of actually deleted records."""
    if not ids:
        return
    count = model_class.query.filter(model_class.id.in_(ids)).delete(synchronize_session=False)
    if count > 0:
        deleted_dict[key] = count
