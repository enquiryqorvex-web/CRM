from datetime import timedelta

import bcrypt
import jwt

from app.core.config import get_settings
from app.core.database import utcnow

ALGORITHM = "HS256"


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt()).decode()


def verify_password(password: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode(), hashed.encode())
    except ValueError:
        return False


def create_access_token(subject_id: int, kind: str = "user", minutes: int | None = None) -> str:
    """kind separates CRM users from platform owners, so one token can never act as the other."""
    settings = get_settings()
    payload = {"sub": str(subject_id), "typ": kind, "exp": utcnow() + timedelta(minutes=minutes or settings.jwt_expire_minutes)}
    return jwt.encode(payload, settings.jwt_secret, algorithm=ALGORITHM)


def decode_access_token(token: str, kind: str = "user") -> int | None:
    try:
        payload = jwt.decode(token, get_settings().jwt_secret, algorithms=[ALGORITHM])
        if payload.get("typ", "user") != kind:
            return None
        return int(payload["sub"])
    except (jwt.PyJWTError, KeyError, ValueError):
        return None
