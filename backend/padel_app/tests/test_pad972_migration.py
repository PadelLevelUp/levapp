"""PAD-972 migration f972a1b2c3d4: message_whatsapp_opens (messaging.whatsapp-handoff rule 9), created only when
absent, dropped only when present. Scratch SQLite with hand-made parents, the way test_pad771_migration proves its own."""
import importlib.util
import pathlib

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations


def _load():
    versions = pathlib.Path(__file__).resolve().parents[2] / "migrations" / "versions"
    (path,) = versions.glob("*pad972_message_whatsapp_opens*.py")
    spec = importlib.util.spec_from_file_location("pad972_mig", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _scratch():
    conn = sa.create_engine("sqlite://").connect()
    conn.exec_driver_sql("CREATE TABLE users (id INTEGER PRIMARY KEY)")
    conn.exec_driver_sql("CREATE TABLE messages (id INTEGER PRIMARY KEY)")
    return conn


def _run(conn, fn):
    mod = _load()
    ctx = MigrationContext.configure(conn)
    with Operations.context(ctx):
        mod.op = Operations(ctx)
        getattr(mod, fn)()


def test_upgrade_creates_the_table_once_keyed_by_message():
    conn = _scratch()
    _run(conn, "upgrade")
    _run(conn, "upgrade")
    insp = sa.inspect(conn)
    cols = {c["name"] for c in insp.get_columns("message_whatsapp_opens")}
    assert cols == {"id", "created_at", "updated_at", "message_id", "opened_by_id", "opened_at"}
    uniques = {u["name"]: u["column_names"] for u in insp.get_unique_constraints("message_whatsapp_opens")}
    assert uniques == {"uq_message_whatsapp_opens_message_id": ["message_id"]}
    fks = {fk["referred_table"]: fk["options"].get("ondelete") for fk in insp.get_foreign_keys("message_whatsapp_opens")}
    assert fks == {"messages": "CASCADE", "users": "SET NULL"}


def test_downgrade_drops_it_and_is_idempotent():
    conn = _scratch()
    _run(conn, "upgrade")
    _run(conn, "downgrade")
    _run(conn, "downgrade")
    assert "message_whatsapp_opens" not in sa.inspect(conn).get_table_names()


def test_it_revises_the_pad938_migration():
    mod = _load()
    assert (mod.revision, mod.down_revision) == ("f972a1b2c3d4", "fa8a07fe29a9")
