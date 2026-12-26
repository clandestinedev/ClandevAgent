"""Gmail OTP login with Resend delivery

Revision ID: d2b7e4a91c63
Revises: 8f3a1c7d2b90
Create Date: 2026-12-26 09:00:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'd2b7e4a91c63'
down_revision: Union[str, None] = '8f3a1c7d2b90'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # Gmail OTP users do not have a Google subject; keep the legacy column nullable.
    op.alter_column(
        'users',
        'google_sub',
        existing_type=sa.String(length=255),
        nullable=True,
    )
    op.create_table(
        'email_login_codes',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('email', sa.String(length=320), nullable=False),
        sa.Column('code_hash', sa.String(length=128), nullable=False),
        sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('consumed_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('attempts', sa.Integer(), server_default=sa.text('0'), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(
        'ix_email_login_codes_email_created',
        'email_login_codes',
        ['email', 'created_at'],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index('ix_email_login_codes_email_created', table_name='email_login_codes')
    op.drop_table('email_login_codes')
    op.alter_column(
        'users',
        'google_sub',
        existing_type=sa.String(length=255),
        nullable=False,
    )
