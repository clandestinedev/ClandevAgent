"""built-in free model config flag

Revision ID: 8f3a1c7d2b90
Revises: 4c29ad9f8881
Create Date: 2026-12-26 00:00:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = '8f3a1c7d2b90'
down_revision: Union[str, None] = '4c29ad9f8881'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        'ai_configs',
        sa.Column('is_system', sa.Boolean(), server_default=sa.text('false'), nullable=False),
    )
    op.create_index('ix_ai_configs_user_system', 'ai_configs', ['user_id', 'is_system'], unique=False)


def downgrade() -> None:
    op.drop_index('ix_ai_configs_user_system', table_name='ai_configs')
    op.drop_column('ai_configs', 'is_system')
