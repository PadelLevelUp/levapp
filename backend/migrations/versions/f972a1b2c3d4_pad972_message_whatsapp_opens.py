"""PAD-972: ``message_whatsapp_opens`` (messaging.whatsapp-handoff rule 9).

One row per message a coach opened in WhatsApp: who opened it last and when. Created only when absent,
dropped only when present (prod and staging drift: migrations are idempotent). No data.

Revision ID: f972a1b2c3d4
Revises: fa8a07fe29a9
Create Date: 2026-12-10 23:00:00.000000
"""
import sqlalchemy as sa
from alembic import op

revision = "f972a1b2c3d4"
down_revision = "fa8a07fe29a9"
branch_labels = None
depends_on = None

TABLE = "message_whatsapp_opens"


def _tables():
    return set(sa.inspect(op.get_bind()).get_table_names())


def upgrade():
    if TABLE in _tables():
        return
    op.create_table(
        TABLE,
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column(
            "message_id", sa.Integer(),
            sa.ForeignKey("messages.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "opened_by_id", sa.Integer(),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("opened_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("message_id", name="uq_message_whatsapp_opens_message_id"),
    )


def downgrade():
    if TABLE in _tables():
        op.drop_table(TABLE)
