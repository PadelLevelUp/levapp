"""PAD-712: ``users.is_superadmin`` carries no server default (delivery.zero-downtime-deploy rule 22).

Production's column kept ``DEFAULT false`` (read 17 Dec 2026 from a schema-only dump); a database
migrated from empty has none, because revision 3ff75d01a5ee adds the column with the default and
drops it in its next line. Why production kept it is not known. The model declares no server
default and always sends a value, so nothing reads it. It was the one difference between
production's schema and the migrations' (the scheduler's own table aside).

- Upgrade: drop the default. Metadata only on Postgres (no row changes, no table rewrite); on a
  database that has no default it changes nothing, so it can run again.
- Downgrade: nothing. The revision before this one declares no default either.

Revision ID: c712d5e6f7a8
Revises: 2fd357010352
Create Date: 2026-12-17 19:40:00.000000
"""
import sqlalchemy as sa
from alembic import op

revision = "c712d5e6f7a8"
down_revision = "2fd357010352"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("users") as batch:
        batch.alter_column("is_superadmin", existing_type=sa.Boolean(), existing_nullable=False,
                           server_default=None)


def downgrade():
    pass
