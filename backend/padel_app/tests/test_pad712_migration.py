"""PAD-712 migration c712d5e6f7a8: ``users.is_superadmin`` carries no server default
(delivery.zero-downtime-deploy rule 22). Production kept ``DEFAULT false``; a from-empty database has
none. Scratch SQLite, the way test_pad840_migration proves its migration."""
import importlib.util
import pathlib

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

CRITERION = "DELIVERY-ZERO-DOWNTIME-DEPLOY-39"


def _load():
    versions = pathlib.Path(__file__).resolve().parents[2] / "migrations" / "versions"
    (path,) = versions.glob("c712d5e6f7a8_*.py")
    spec = importlib.util.spec_from_file_location("pad712_mig", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _run(conn, fn):
    mod = _load()
    ctx = MigrationContext.configure(conn)
    with Operations.context(ctx):
        mod.op = Operations(ctx)
        getattr(mod, fn)()


def _column(conn):
    (col,) = [c for c in sa.inspect(conn).get_columns("users") if c["name"] == "is_superadmin"]
    return col


def _users(conn, default_clause):
    conn.exec_driver_sql(
        "CREATE TABLE users (id INTEGER PRIMARY KEY, username VARCHAR(80), "
        f"is_superadmin BOOLEAN {default_clause} NOT NULL)"
    )
    conn.exec_driver_sql("INSERT INTO users (id, username, is_superadmin) VALUES (1, 'a', 0), (2, 'b', 1)")


def _rows(conn):
    return [tuple(r) for r in conn.exec_driver_sql("SELECT id, username, is_superadmin FROM users ORDER BY id")]


@pytest.mark.criterion(CRITERION)
def test_it_drops_the_stray_default_and_keeps_the_rows():
    with sa.create_engine("sqlite://").connect() as conn:
        _users(conn, "DEFAULT 0")
        assert _column(conn)["default"] is not None
        _run(conn, "upgrade")
        col = _column(conn)
        assert col["default"] is None
        assert col["nullable"] is False
        assert _rows(conn) == [(1, "a", 0), (2, "b", 1)]
        # A second run changes nothing and raises nothing.
        _run(conn, "upgrade")
        assert _column(conn)["default"] is None
        assert _rows(conn) == [(1, "a", 0), (2, "b", 1)]


@pytest.mark.criterion(CRITERION)
def test_a_table_that_never_had_the_default_is_left_as_it_is_and_downgrade_does_nothing():
    with sa.create_engine("sqlite://").connect() as conn:
        _users(conn, "")
        _run(conn, "upgrade")
        col = _column(conn)
        assert (col["default"], col["nullable"]) == (None, False)
        _run(conn, "downgrade")
        col = _column(conn)
        assert (col["default"], col["nullable"]) == (None, False)
        assert _rows(conn) == [(1, "a", 0), (2, "b", 1)]


@pytest.mark.criterion(CRITERION)
def test_it_follows_the_engine_version_default():
    mod = _load()
    assert (mod.revision, mod.down_revision) == ("c712d5e6f7a8", "2fd357010352")
