"""Email password registration

Revision ID: f4c8a2d6e1b7
Revises: d2b7e4a91c63
Create Date: 2026-12-26 10:40:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'f4c8a2d6e1b7'
down_revision: Union[str, None] = 'd2b7e4a91c63'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # Existing accounts keep working; password_hash is filled after email registration.
    op.add_column('users', sa.Column('password_hash', sa.String(length=255), nullable=True))
    op.add_column(
        'email_login_codes',
        sa.Column('purpose', sa.String(length=20), nullable=False, server_default='login'),
    )
    op.add_column('email_login_codes', sa.Column('password_hash', sa.String(length=255), nullable=True))


def downgrade() -> None:
    op.drop_column('email_login_codes', 'password_hash')
    op.drop_column('email_login_codes', 'purpose')
    op.drop_column('users', 'password_hash')
