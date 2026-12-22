"""notifications.engine-settings rule 4 (the orchestrator, 22 Dec 2026): a side choice is fixed when it is made.

Data only, no schema change. Students'-list entries stored as ``own`` / ``other`` (relative to the student's
side with the coach, read at read time) become the absolute side they meant, **only where that is exact**:
an active entry with no fixed side, on a class not started, whose coach-player link has not changed since
the join (``coach_in_player.updated_at`` set and not after the entry's ``joined_at``). ``own`` becomes the
link's side, ``other`` the opposite; a link that plays both sides (or none) gives either (``sides`` ``both``).
Every other relative entry is left exactly as it is (the link's side at the join is kept nowhere); ``flask
waiting-list relative-sides`` lists them for the owner, and with ``--apply`` converts any exact entry an older
pod wrote during the rollout. Idempotent. ``waiting_list_entries.sides`` stays: an older pod still reads it;
a later release drops it.

- Upgrade: convert the exact entries (the same test and mapping as ``services.relative_sides``, written out
  here so this revision does not move with the app's code).
- Downgrade: nothing. An absolute side is read the same by the code before this revision.

Revision ID: a5e1d0c2b9f4
Revises: c712d5e6f7a8
Create Date: 2026-12-22 13:00:00.000000
"""
from alembic import op

revision = "a5e1d0c2b9f4"
down_revision = "c712d5e6f7a8"
branch_labels = None
depends_on = None


_OPPOSITE = {"left": "right", "right": "left"}


def _dt(value):
    from datetime import datetime

    if value is None or isinstance(value, datetime):
        return value
    return datetime.fromisoformat(str(value))


def upgrade():
    from datetime import datetime, timezone
    from zoneinfo import ZoneInfo

    import sqlalchemy as sa

    bind = op.get_bind()
    now = datetime.now(timezone.utc).astimezone(ZoneInfo("Europe/Lisbon")).replace(tzinfo=None)  # wall clock
    rows = bind.execute(sa.text("""
        SELECT w.id, w.sides, w.joined_at, li.start_datetime, cp.side AS link_side, cp.updated_at AS link_updated_at
        FROM waiting_list_entries w
        JOIN lesson_instances li ON li.id = w.lesson_instance_id
        LEFT JOIN coach_in_player cp ON cp.coach_id = w.coach_id AND cp.player_id = w.player_id
        WHERE w.is_active = :active AND w.side IS NULL AND w.sides IN ('own', 'other')
          AND (w.added_by IS NULL OR w.added_by <> 'coach')
    """), {"active": True}).mappings().all()
    for r in rows:
        start, joined, updated = _dt(r["start_datetime"]), _dt(r["joined_at"]), _dt(r["link_updated_at"])
        if start is None or start <= now or updated is None or joined is None or updated > joined:
            continue                                         # not exact: listed by the command, never touched
        link = r["link_side"]
        side, sides = ((None, "both") if link not in _OPPOSITE
                       else (link if r["sides"] == "own" else _OPPOSITE[link], None))
        bind.execute(sa.text("UPDATE waiting_list_entries SET side = :side, sides = :sides WHERE id = :id "
                             "AND side IS NULL AND sides IN ('own', 'other')"),
                     {"side": side, "sides": sides, "id": r["id"]})


def downgrade():
    pass
