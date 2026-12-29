"""Persist Drop Doc extraction metadata and document conversations."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "d21fa0bc8434"
down_revision = "f4c8a2d6e1b7"
branch_labels = None
depends_on = None


def upgrade() -> None:
    json_type = sa.JSON().with_variant(JSONB(), "postgresql")
    op.add_column("stored_files", sa.Column("document_data", json_type, nullable=True))
    op.add_column("stored_files", sa.Column("upload_id", sa.String(96), nullable=True))
    op.create_index("uq_stored_files_owner_upload", "stored_files", ["user_id", "upload_id"], unique=True)
    op.add_column("drop_doc_jobs", sa.Column("document_activity", json_type, nullable=True))


def downgrade() -> None:
    op.drop_column("drop_doc_jobs", "document_activity")
    op.drop_index("uq_stored_files_owner_upload", table_name="stored_files")
    op.drop_column("stored_files", "upload_id")
    op.drop_column("stored_files", "document_data")
