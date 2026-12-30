"""
Encryption at rest for secrets an admin saves in the app (the AI API keys).

The keys sit in the `app_settings` table, so anyone with a database dump
would otherwise have them in plain text. They are encrypted with Fernet
(AES-128-CBC + HMAC) under a key derived from SECRET_KEY, which lives in
backend/.env and never in the database.

Consequence worth knowing: changing SECRET_KEY makes the saved keys
unreadable. `decrypt` then returns None and the AI Settings screen reports
the key as needing to be re-entered -- nothing crashes.
"""
import base64
import hashlib

from cryptography.fernet import Fernet, InvalidToken

from app.core.config import settings


def _fernet() -> Fernet:
    digest = hashlib.sha256(b"neo-mis/app-secrets/v1:" + settings.SECRET_KEY.encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt(plain: str) -> str:
    return _fernet().encrypt(plain.encode("utf-8")).decode("ascii")


def decrypt(token: str) -> str | None:
    if not token:
        return None
    try:
        return _fernet().decrypt(token.encode("ascii")).decode("utf-8")
    except (InvalidToken, ValueError):
        return None
