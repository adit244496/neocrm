"""
Centralized application settings, loaded from environment variables (and an
optional local .env file for development). See ../../.env.example for every
variable this app reads and safe placeholder values.

Structured to match asset-management-it/backend/app/core/config.py: a plain
Settings class instantiated once as a module-level singleton, rather than a
pydantic-settings model.
"""
import os

from dotenv import load_dotenv

load_dotenv()


def _flag(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


class Settings:
    def __init__(self):
        self.PROJECT_NAME: str = "NEO Sales MIS API"

        # --- Database ---------------------------------------------------------
        self.DATABASE_URL: str = os.getenv(
            "DATABASE_URL",
            "postgresql+pg8000://postgres:postgres@localhost:5432/neo_sales_mis",
        )

        # --- Source data ------------------------------------------------------
        # The "set path": the folder whose CSV exports are the dashboard's
        # data. Read by this backend, so the API host is what needs access to
        # it -- not each user's machine, which is the point of moving off the
        # single-file prototype.
        self.DATA_FOLDER: str = os.getenv(
            "DATA_FOLDER",
            r"E:\SAP TABLEAU\OneDrive - ambujaneotiaholdings\NEO_SALES_MIS",
        )

        # The Plant -> Project lookup. Ingested like any other file, but
        # flagged so it is not offered as a dataset to chart.
        self.MASTER_FILE: str = os.getenv("MASTER_FILE", "Master.CSV")

        # Ingest whatever is in the folder during create_app(), so a fresh
        # install shows data without anyone pressing Refresh first.
        self.INGEST_ON_STARTUP: bool = _flag("INGEST_ON_STARTUP", True)

        # --- JWT --------------------------------------------------------------
        self.SECRET_KEY: str = os.getenv("SECRET_KEY", "change-me-in-.env")
        self.ALGORITHM: str = os.getenv("ALGORITHM", "HS256")
        # Minutes until an access token expires. 720 = 12 hours.
        self.ACCESS_TOKEN_EXPIRE_MINUTES: int = int(os.getenv("ACCESS_TOKEN_EXPIRE_MINUTES", "720"))

        # --- Seed admin user --------------------------------------------------
        # Created once on startup only if the `users` table is empty.
        self.ADMIN_USERNAME: str = os.getenv("ADMIN_USERNAME", "admin")
        self.ADMIN_PASSWORD: str = os.getenv("ADMIN_PASSWORD", "ChangeMe123!")
        self.ADMIN_FULL_NAME: str = os.getenv("ADMIN_FULL_NAME", "Administrator")

        # Starting password for accounts an admin creates. Shared, therefore
        # not a secret: each such account is flagged `must_change_password`,
        # so it reaches the change-password screen and nothing else.
        self.NEW_USER_DEFAULT_PASSWORD: str = os.getenv("NEW_USER_DEFAULT_PASSWORD", "Welcome@123")

        # --- CORS -------------------------------------------------------------
        self.CORS_ORIGINS: str = os.getenv("CORS_ORIGINS", "*")


settings = Settings()
