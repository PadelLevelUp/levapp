"""PAD-944: ``notification_configs.engine_version`` defaults to ``new`` (notifications.config rule 18).

Every coach is on the new engine and the old engine's tick and daily pass are retired (wave 2a), so a row
written without an engine (a raw insert, an import, a fixture) must not land on ``old``. The model's
default follows. No row changes: every existing row already says what it is (all six prod rows read
``new``, 9 Dec 2026).

- Upgrade: the column's server default becomes ``'new'``.
- Downgrade: back to ``'old'``.

Revision ID: 2fd357010352
Revises: fa8a07fe29a9
Create Date: 2026-12-10 01:10:00.000000
"""
import sqlalchemy as sa
from alembic import op

revision = "2fd357010352"
down_revision = "fa8a07fe29a9"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("notification_configs") as batch:
        batch.alter_column("engine_version", existing_type=sa.String(length=3), existing_nullable=False,
                           server_default="new")


def downgrade():
    with op.batch_alter_table("notification_configs") as batch:
        batch.alter_column("engine_version", existing_type=sa.String(length=3), existing_nullable=False,
                           server_default="old")
