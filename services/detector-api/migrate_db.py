from sqlalchemy import text

from database import engine
from models import Base


def migrate():
    Base.metadata.create_all(bind=engine)

    with engine.begin() as connection:
        connection.execute(text("""
            ALTER TABLE alerts
            ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMPTZ
        """))
        connection.execute(text("""
            ALTER TABLE alerts
            ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ
        """))
        connection.execute(text("""
            ALTER TABLE alerts
            ADD COLUMN IF NOT EXISTS changed_by VARCHAR(100)
        """))
        connection.execute(text("""
            ALTER TABLE alerts
            ADD COLUMN IF NOT EXISTS ml_status VARCHAR(20)
        """))
        connection.execute(text("""
            ALTER TABLE sites
            ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE
        """))

    print("Database migration completed successfully!")


if __name__ == "__main__":
    migrate()
