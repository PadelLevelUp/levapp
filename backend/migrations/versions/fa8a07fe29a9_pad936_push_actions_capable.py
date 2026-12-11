"""PAD-936: the push-actions capability on the device token (notifications.push-actions rule 4).

`device_tokens.push_actions_capable` (default off) says the registering build declared
`push-actions`, so its pushes may carry the Yes/No category. Added only when absent (prod and
staging drift: migrations must be idempotent). No data is written: the server default fills
existing rows, so every token in the field keeps today's payload.

Revision ID: fa8a07fe29a9
Revises: e938a5b1c2d3
"""
from alembic import op
import sqlalchemy as sa

revision = "fa8a07fe29a9"
down_revision = "e938a5b1c2d3"
branch_labels = None
depends_on = None


def _has_column(table, name):
    return name in {c["name"] for c in sa.inspect(op.get_bind()).get_columns(table)}


def upgrade():
    if not _has_column("device_tokens", "push_actions_capable"):
        op.add_column(
            "device_tokens",
            sa.Column("push_actions_capable", sa.Boolean(), nullable=False, server_default=sa.false()),
        )


def downgrade():
    if _has_column("device_tokens", "push_actions_capable"):
        op.drop_column("device_tokens", "push_actions_capable")
