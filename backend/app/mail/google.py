"""Connect with Google: send company email through the Gmail API instead of SMTP.

Only the gmail.send scope is asked for (plus the account's email address), so Qorvex can send mail as the
connected account but can never read the inbox. The refresh token is stored encrypted; access tokens are
fetched when needed and kept in memory until they expire.
"""

from __future__ import annotations

import base64
import secrets
import threading
import time
from datetime import timedelta
from email.message import EmailMessage
from urllib.parse import urlencode

import httpx
import jwt

from app.core.config import get_settings
from app.core.database import utcnow

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"
SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send"
SCOPES = "openid email profile https://www.googleapis.com/auth/gmail.send"
TIMEOUT = 20


class GoogleError(Exception):
    """Shown to the user as-is."""


def available() -> bool:
    s = get_settings()
    return bool(s.google_client_id and s.google_client_secret)


def redirect_uri(api_base: str) -> str:
    base = get_settings().public_api_url.strip().rstrip("/") or api_base.rstrip("/")
    return f"{base}/api/email/google/callback"


def make_state(org_id: int, user_id: int, return_to: str) -> str:
    """Signed, short-lived state so the callback knows which company asked and can't be forged."""
    payload = {"typ": "google-mail", "org": org_id, "uid": user_id, "ret": return_to, "n": secrets.token_urlsafe(8),
               "exp": utcnow() + timedelta(minutes=10)}
    return jwt.encode(payload, get_settings().jwt_secret, algorithm="HS256")


def read_state(state: str) -> dict:
    try:
        data = jwt.decode(state, get_settings().jwt_secret, algorithms=["HS256"])
    except jwt.PyJWTError as e:
        raise GoogleError("The Google sign-in link expired. Please try again.") from e
    if data.get("typ") != "google-mail":
        raise GoogleError("Invalid sign-in request")
    return data


def auth_url(state: str, api_base: str, login_hint: str | None = None) -> str:
    q = {"client_id": get_settings().google_client_id, "redirect_uri": redirect_uri(api_base), "response_type": "code",
         "scope": SCOPES, "access_type": "offline", "prompt": "consent", "include_granted_scopes": "true", "state": state}
    if login_hint:
        q["login_hint"] = login_hint
    return f"{AUTH_URL}?{urlencode(q)}"


def exchange(code: str, api_base: str) -> dict:
    """Code → tokens + the account's address. Returns {email, name, refresh_token, scope}."""
    s = get_settings()
    try:
        r = httpx.post(TOKEN_URL, data={"code": code, "client_id": s.google_client_id, "client_secret": s.google_client_secret,
                                        "redirect_uri": redirect_uri(api_base), "grant_type": "authorization_code"}, timeout=TIMEOUT)
        tok = r.json()
    except (httpx.HTTPError, ValueError) as e:
        raise GoogleError("Couldn't reach Google. Please try again.") from e
    if r.status_code != 200 or "access_token" not in tok:
        raise GoogleError(f"Google said no: {tok.get('error_description') or tok.get('error') or r.status_code}")
    if "gmail.send" not in (tok.get("scope") or ""):
        raise GoogleError("Please tick 'Send email on your behalf' on Google's screen, otherwise Qorvex can't send.")
    if not tok.get("refresh_token"):
        raise GoogleError("Google didn't give lasting access. Remove Qorvex from your Google account's third-party access and connect again.")
    try:
        info = httpx.get(USERINFO_URL, headers={"Authorization": f"Bearer {tok['access_token']}"}, timeout=TIMEOUT).json()
    except (httpx.HTTPError, ValueError) as e:
        raise GoogleError("Couldn't read the Google account's address") from e
    if not info.get("email") or not info.get("email_verified", True):
        raise GoogleError("This Google account has no verified email address")
    _cache_put(tok["refresh_token"], tok["access_token"], int(tok.get("expires_in") or 3600))
    return {"email": info["email"].lower(), "name": info.get("name") or "", "refresh_token": tok["refresh_token"], "scope": tok.get("scope")}


def revoke(refresh_token: str) -> None:
    try:
        httpx.post(REVOKE_URL, data={"token": refresh_token}, timeout=TIMEOUT)
    except httpx.HTTPError:
        pass  # disconnecting locally is what matters
    _cache.pop(refresh_token, None)


# ---------------------------------------------------------------- access tokens
_cache: dict[str, tuple[str, float]] = {}
_lock = threading.Lock()


def _cache_put(refresh: str, access: str, expires_in: int) -> None:
    with _lock:
        _cache[refresh] = (access, time.time() + max(60, expires_in - 120))


def access_token(refresh_token: str) -> str:
    with _lock:
        hit = _cache.get(refresh_token)
        if hit and hit[1] > time.time():
            return hit[0]
    s = get_settings()
    if not available():
        raise GoogleError("Google sign-in isn't set up on this server (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).")
    try:
        r = httpx.post(TOKEN_URL, data={"client_id": s.google_client_id, "client_secret": s.google_client_secret,
                                        "refresh_token": refresh_token, "grant_type": "refresh_token"}, timeout=TIMEOUT)
        tok = r.json()
    except (httpx.HTTPError, ValueError) as e:
        raise GoogleError("Couldn't reach Google to send. Please try again.") from e
    if r.status_code != 200 or "access_token" not in tok:
        if tok.get("error") == "invalid_grant":
            raise GoogleError("Google access was removed or expired. An admin needs to connect Google again in Email → Mailbox.")
        raise GoogleError(f"Google refused: {tok.get('error_description') or tok.get('error') or r.status_code}")
    _cache_put(refresh_token, tok["access_token"], int(tok.get("expires_in") or 3600))
    return tok["access_token"]


def send(refresh_token: str, msg: EmailMessage) -> str:
    """Send one message through Gmail. Returns Gmail's message id."""
    raw = base64.urlsafe_b64encode(msg.as_bytes()).decode()
    for attempt in range(2):
        token = access_token(refresh_token)
        try:
            r = httpx.post(SEND_URL, json={"raw": raw}, headers={"Authorization": f"Bearer {token}"}, timeout=TIMEOUT)
        except httpx.HTTPError as e:
            raise GoogleError(f"Couldn't reach Gmail: {e}") from e
        if r.status_code == 401 and attempt == 0:
            _cache.pop(refresh_token, None)  # token went stale early; refresh once
            continue
        if r.status_code >= 400:
            try:
                err = r.json().get("error", {})
                text = err.get("message") or str(r.status_code)
            except ValueError:
                text = str(r.status_code)
            if r.status_code == 429 or "limit" in text.lower():
                raise GoogleError(f"Gmail's sending limit was reached: {text}")
            raise GoogleError(f"Gmail refused the email: {text}")
        return r.json().get("id", "")
    raise GoogleError("Gmail refused the sign-in")
