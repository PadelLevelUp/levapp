"""PAD-957: ``users.usage_events_opt_out`` (client.usage-events rule 9).

A user's opt-out of usage events, off by default. The events route drops an opted-out user's events before
anything is forwarded; the switch in Settings on web and iOS comes with the client wave.

- Upgrade: adds the column only when absent (prod and staging drift: migrations are idempotent), NOT NULL
  with a server default of false, so every existing user starts opted in, as the owner decided (no prompt,
  an opt-out).
- Downgrade: drops it, only when present.

Revision ID: 7110c5ec48b2
Revises: f972a1b2c3d4
Create Date: 2026-12-10 19:30:00.000000
"""
import sqlalchemy as sa
from alembic import op

revision = "7110c5ec48b2"
down_revision = "f972a1b2c3d4"
branch_labels = None
depends_on = None

TABLE = "users"
COLUMN = "usage_events_opt_out"


def _has_column() -> bool:
    return COLUMN in {c["name"] for c in sa.inspect(op.get_bind()).get_columns(TABLE)}


def upgrade():
    if not _has_column():
        op.add_column(TABLE, sa.Column(COLUMN, sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade():
    if _has_column():
        op.drop_column(TABLE, COLUMN)
