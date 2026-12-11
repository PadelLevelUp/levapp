"""PAD-944 migration 2fd357010352: notification_configs.engine_version defaults to new (notifications.config
rule 18), and back to old on downgrade. It revises PAD-972's migration (staging took fa8a07fe29a9, then
f972a1b2c3d4 on it), so the chain keeps one head. Scratch SQLite with a hand-made table, the way test_pad938_migration proves its own."""
import importlib.util
import pathlib

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations


def _load():
    versions = pathlib.Path(__file__).resolve().parents[2] / "migrations" / "versions"
    (path,) = versions.glob("*pad944_engine_version_default_new*.py")
    spec = importlib.util.spec_from_file_location("pad944_mig", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _run(conn, step):
    mod = _load()
    ctx = MigrationContext.configure(conn)
    mod.op = Operations(ctx)
    getattr(mod, step)()


def _default_version(conn):
    conn.execute(sa.text("DELETE FROM notification_configs"))
    conn.execute(sa.text("INSERT INTO notification_configs (coach_id) VALUES (1)"))
    return conn.execute(sa.text("SELECT engine_version FROM notification_configs")).scalar()


def test_it_revises_the_whatsapp_opens_migration():
    mod = _load()
    assert (mod.revision, mod.down_revision) == ("2fd357010352", "f972a1b2c3d4")


def test_upgrade_defaults_to_new_and_downgrade_back_to_old():
    conn = sa.create_engine("sqlite://").connect()
    conn.execute(sa.text("CREATE TABLE notification_configs (id INTEGER PRIMARY KEY, coach_id INTEGER, "
                         "engine_version VARCHAR(3) NOT NULL DEFAULT 'old')"))
    _run(conn, "upgrade")
    assert _default_version(conn) == "new"
    _run(conn, "downgrade")
    assert _default_version(conn) == "old"
