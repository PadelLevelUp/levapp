"""PAD-938 migration e938a5b1c2d3: engine_sessions.asks_off_at and asks_since, added only when absent, the
deploy's backfill (engine-store rule 23), dropped on downgrade. Scratch SQLite with hand-made tables, the way
test_pad771_migration proves its own."""
import importlib.util
import pathlib
from datetime import datetime

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

NOW = datetime(2026, 12, 8, 17, 0)


def _load():
    versions = pathlib.Path(__file__).resolve().parents[2] / "migrations" / "versions"
    (path,) = versions.glob("*pad938_engine_sessions_asks_since*.py")
    spec = importlib.util.spec_from_file_location("pad938_mig", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    mod._now = lambda: (NOW, NOW)
    return mod


def _scratch():
    conn = sa.create_engine("sqlite://").connect()
    for sql in (
        "CREATE TABLE lessons (id INTEGER PRIMARY KEY, type VARCHAR(10), auto_invites BOOLEAN)",
        "CREATE TABLE lesson_instances (id INTEGER PRIMARY KEY, lesson_id INTEGER, start_datetime DATETIME,"
        " status VARCHAR(20), notifications_enabled BOOLEAN, auto_invites BOOLEAN)",
        "CREATE TABLE notification_configs (id INTEGER PRIMARY KEY, coach_id INTEGER, auto_notify_enabled BOOLEAN)",
        "CREATE TABLE engine_sessions (lesson_instance_id INTEGER PRIMARY KEY, coach_id INTEGER)",
        # coach 1 has automatic notifications on, coach 2 off
        "INSERT INTO notification_configs VALUES (1, 1, 1), (2, 2, 0)",
        "INSERT INTO lessons VALUES (1, 'academy', NULL), (2, 'private', NULL)",
        # 10: asks and fills; 11: asks only (private); 12: class notifications off; 13: coach off;
        # 14: asks only but already started (not touched)
        "INSERT INTO lesson_instances VALUES (10, 1, '2026-12-09 10:00:00', 'scheduled', 1, NULL),"
        " (11, 2, '2026-12-09 10:00:00', 'scheduled', 1, NULL), (12, 1, '2026-12-09 10:00:00', 'scheduled', 0, NULL),"
        " (13, 1, '2026-12-09 10:00:00', 'scheduled', 1, NULL), (14, 2, '2026-12-08 09:00:00', 'scheduled', 1, NULL)",
        "INSERT INTO engine_sessions VALUES (10, 1), (11, 1), (12, 1), (13, 2), (14, 1)",
    ):
        conn.exec_driver_sql(sql)
    return conn


def _run(conn, fn):
    mod = _load()
    ctx = MigrationContext.configure(conn)
    with Operations.context(ctx):
        mod.op = Operations(ctx)
        getattr(mod, fn)()


def _rows(conn):
    return {r[0]: (r[1], r[2]) for r in conn.exec_driver_sql(
        "SELECT lesson_instance_id, asks_off_at, asks_since FROM engine_sessions").fetchall()}


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-71")
def test_the_migration_backfills_and_walks_up_and_down():
    conn = _scratch()
    _run(conn, "upgrade")
    _run(conn, "upgrade")                                   # idempotent: no second column, no rewrite
    cols = [c["name"] for c in sa.inspect(conn).get_columns("engine_sessions")]
    assert cols.count("asks_off_at") == 1 and cols.count("asks_since") == 1
    rows = _rows(conn)
    stamp = str(NOW)
    assert rows[10] == (None, None)                         # asks and fills: unchanged
    assert rows[11][0] is None and rows[11][1].startswith(stamp)   # asks only: reminded from the deploy on
    assert rows[12][0].startswith(stamp) and rows[12][1] is None   # class off: its switch-on will be a start
    assert rows[13][0].startswith(stamp) and rows[13][1] is None   # coach off: the same
    assert rows[14] == (None, None)                         # already started: not touched

    _run(conn, "downgrade")
    _run(conn, "downgrade")
    cols = {c["name"] for c in sa.inspect(conn).get_columns("engine_sessions")}
    assert not {"asks_off_at", "asks_since"} & cols


def test_it_revises_the_decline_source_migration():
    mod = _load()
    assert (mod.revision, mod.down_revision) == ("e938a5b1c2d3", "d772a1b2c3d4")
