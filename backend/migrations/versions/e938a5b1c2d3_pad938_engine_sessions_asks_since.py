"""PAD-938: ``engine_sessions.asks_off_at`` and ``asks_since`` (notifications.engine-store rule 23).

The owner's answer 4 of 8 Dec 2026: a reminder whose due time passed while a class was not being worked is
not sent late. Two nullable timestamps per new-engine session (naive UTC): since when it does not ask, and
when it began asking again. Both empty means "asked since it was created": no limit, as before.

- Upgrade: adds each column only when absent (prod and staging drift: migrations are idempotent), then the
  deploy's backfill, over the sessions that have not started and are not cancelled:
  - a session that asks without filling (the coach's automatic notifications and the class's notifications
    on, its effective automatic invitations off: the classes the split newly reminds) gets ``asks_since`` =
    now, so a slot already passed is not sent late;
  - a session that does not ask gets ``asks_off_at`` = now, so its later switch-on is a start;
  - every other session keeps both empty. A row already set is never written again.
- Downgrade: drops both columns, each only when present.

Revision ID: e938a5b1c2d3
Revises: d772a1b2c3d4
Create Date: 2026-12-08 17:00:00.000000
"""
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

import sqlalchemy as sa
from alembic import op

revision = "e938a5b1c2d3"
down_revision = "d772a1b2c3d4"
branch_labels = None
depends_on = None

COLUMNS = ("asks_off_at", "asks_since")

#: The sessions that have not started and are not cancelled (start is Lisbon wall clock, R-023).
_UPCOMING = """
    SELECT es.lesson_instance_id FROM engine_sessions es
    JOIN lesson_instances li ON li.id = es.lesson_instance_id
    WHERE li.start_datetime > :wall AND li.status <> 'canceled'
"""
#: Rule 18's asks: the coach's automatic notifications and the class's notifications on.
_ASKS = """
    SELECT es.lesson_instance_id FROM engine_sessions es
    JOIN lesson_instances li ON li.id = es.lesson_instance_id
    JOIN notification_configs nc ON nc.coach_id = es.coach_id
    WHERE nc.auto_notify_enabled = :yes AND li.notifications_enabled = :yes
"""
#: Rule 18's fills, beyond asking: the effective automatic invitations (instance, else lesson, else type).
_FILLS = """
    SELECT es.lesson_instance_id FROM engine_sessions es
    JOIN lesson_instances li ON li.id = es.lesson_instance_id
    JOIN lessons l ON l.id = li.lesson_id
    WHERE COALESCE(li.auto_invites, l.auto_invites, CASE WHEN l.type = 'private' THEN :no ELSE :yes END) = :yes
"""


def _columns(bind) -> set:
    return {c["name"] for c in sa.inspect(bind).get_columns("engine_sessions")}


def _now() -> tuple[datetime, datetime]:
    """(naive UTC, naive Lisbon wall clock) for now."""
    utc = datetime.now(timezone.utc)
    return utc.replace(tzinfo=None), utc.astimezone(ZoneInfo("Europe/Lisbon")).replace(tzinfo=None)


def upgrade():
    bind = op.get_bind()
    present = _columns(bind)
    for name in COLUMNS:
        if name not in present:
            op.add_column("engine_sessions", sa.Column(name, sa.DateTime(), nullable=True))
    now, wall = _now()
    params = {"now": now, "wall": wall, "yes": True, "no": False}
    bind.execute(sa.text(f"""
        UPDATE engine_sessions SET asks_since = :now
        WHERE asks_since IS NULL AND asks_off_at IS NULL
          AND lesson_instance_id IN ({_UPCOMING}) AND lesson_instance_id IN ({_ASKS})
          AND lesson_instance_id NOT IN ({_FILLS})"""), params)
    bind.execute(sa.text(f"""
        UPDATE engine_sessions SET asks_off_at = :now
        WHERE asks_since IS NULL AND asks_off_at IS NULL
          AND lesson_instance_id IN ({_UPCOMING}) AND lesson_instance_id NOT IN ({_ASKS})"""), params)


def downgrade():
    bind = op.get_bind()
    present = _columns(bind)
    for name in COLUMNS:
        if name in present:
            with op.batch_alter_table("engine_sessions") as batch:
                batch.drop_column(name)
