"""Encrypt WhatsApp secrets at rest.

Key: WA_ENCRYPTION_KEY from .env if set, otherwise derived from JWT_SECRET. If you rotate
JWT_SECRET without setting WA_ENCRYPTION_KEY, saved tokens can no longer be read and each
company must paste its Meta access token again (Settings shows "Re-enter token").
"""

import base64
import hashlib

from cryptography.fernet import Fernet, InvalidToken

from app.core.config import get_settings


def _fernet() -> Fernet:
    s = get_settings()
    secret = (s.wa_encryption_key or s.jwt_secret).encode()
    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(b"qorvex-wa:" + secret).digest()))


def encrypt(value: str | None) -> str | None:
    return _fernet().encrypt(value.encode()).decode() if value else None


def decrypt(value: str | None) -> str | None:
    if not value:
        return None
    try:
        return _fernet().decrypt(value.encode()).decode()
    except InvalidToken:
        return None


def hash_key(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()
