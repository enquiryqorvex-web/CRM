import json
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BeforeValidator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[2]


def _parse_cors_origins(v: object) -> list[str]:
    if isinstance(v, list):
        return [str(x).strip().rstrip("/") for x in v if str(x).strip()]
    if isinstance(v, str):
        s = v.strip()
        if not s:
            return []
        if s.startswith("["):
            return [str(x).strip().rstrip("/") for x in json.loads(s) if str(x).strip()]
        return [part.strip().rstrip("/") for part in s.split(",") if part.strip()]
    return []


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=BACKEND_DIR / ".env", env_file_encoding="utf-8", extra="ignore")

    app_name: str = "Qorvex API"
    # SQLite for local dev; PostgreSQL: postgresql+psycopg://user:pass@localhost:5432/qorvex
    database_url: str = "sqlite:///./qorvex.db"
    jwt_secret: str = "change-me-in-production"
    jwt_expire_minutes: int = 60 * 24 * 7
    cors_origins: Annotated[list[str], NoDecode, BeforeValidator(_parse_cors_origins)] = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ]
    cors_origin_regex: str = ""

    # ---------------- AI: LLM (call analysis) ----------------
    # Swap providers later by changing these values only — no code changes in the routes.
    llm_provider: Literal["gemini", "none"] = "gemini"
    gemini_api_key: str = ""
    # Primary model + comma-separated fallbacks, tried in order when a model is busy (503/504/429).
    # Flash-Lite is fast and has the most free-tier capacity; bigger Flash models are often busy.
    gemini_model: str = "gemini-3.5-flash-lite"
    gemini_fallback_models: str = "gemini-3.6-flash,gemini-3.8-flash"
    # Free-tier Gemini content may be used by Google to improve its products. Keep True until
    # you move to a paid key, so the app warns users not to upload confidential client calls.
    llm_free_tier: bool = True
    # Per model attempt; a hung model fails over to the next one instead of blocking the user.
    llm_timeout_seconds: int = 45

    # ---------------- AI: Speech-to-text for recorded calls ----------------
    # local_whisper: free and private, but needs RAM/CPU (a GPU for speed).
    # gemini: recordings are sent to Google Gemini; works on small servers (Render free/starter).
    stt_provider: Literal["local_whisper", "gemini", "none"] = "local_whisper"
    # Gemini only: the longest a whole-call transcription may take before it is retried.
    stt_gemini_timeout_seconds: int = 300
    # tiny | base | small | medium | large-v3 | large-v3-turbo  (bigger = better Tamil, slower)
    whisper_model: str = "small"
    whisper_device: Literal["auto", "cpu", "cuda"] = "auto"
    # auto -> int8 on CPU, int8_float16 on GPU (fits a 4 GB RTX 3050)
    whisper_compute_type: str = "auto"
    # Empty = auto-detect. Use "ta" to force Tamil, "en" for English.
    whisper_language: str = ""
    whisper_initial_prompt: str = "Sales call between an Indian sales executive and a customer, in Tamil and English."
    whisper_models_dir: str = str(BACKEND_DIR / "models")

    # ---------------- Live Call Coach ----------------
    # gemini: fast (~2 s per clip) and good with Tamil/Tanglish; audio clips are sent to Google.
    # local_whisper: stays on your server, but needs a GPU to keep up live (CPU is 3-20x slower than real time).
    live_stt_provider: Literal["gemini", "local_whisper"] = "gemini"
    # Sarvam AI streaming speech-to-text (sarvam.ai). With a key, the live coach streams the call audio continuously
    # (words in ~1 s, tips within ~1 s) instead of sending 8-second clips. Empty = the clip mode above.
    sarvam_api_key: str = ""
    sarvam_model: str = "saaras:v4"
    sarvam_ws_url: str = "wss://api.sarvam.ai/speech-to-text-realtime/ws"
    sarvam_inr_per_min: float = 0.49  # what Sarvam charges us, for the owner's AI Spend profit figures

    # ---------------- WhatsApp Voice Note Intelligence ----------------
    # Customer voice notes are transcribed, summarised and turned into lead details + a suggested reply.
    # gemini: fast and good with Tamil/Tanglish; the clip is sent to Google. Falls back to local Whisper
    # when no Gemini key is set. local_whisper: stays on your server (slower on CPU).
    voice_note_stt_provider: Literal["gemini", "local_whisper"] = "gemini"

    # ---------------- Live monitoring (LiveKit) ----------------
    # Camera + screen streams go through a LiveKit server (cloud.livekit.io or self-hosted).
    # Leave empty to keep monitoring off; the HR settings toggle only works once these are set.
    livekit_url: str = ""  # wss://your-project.livekit.cloud
    livekit_api_key: str = ""
    livekit_api_secret: str = ""

    # Auto check-out + monitoring verifier loop. Tests turn it off.
    background_jobs: bool = True
    # Skip create_all / add_missing_columns entirely on boot (useful once schema is managed externally).
    skip_schema_check: bool = False
    # Idle check intervals (seconds) when no active campaign/job is running.
    wa_worker_idle_seconds: int = 60
    email_worker_idle_seconds: int = 60
    hr_loop_seconds: int = 180

    # ---------------- WhatsApp (Meta Cloud API) ----------------
    meta_graph_version: str = "v23.0"
    # Public HTTPS address of this API, used for the webhook URL shown in WhatsApp Settings
    # (e.g. https://api.yourdomain.com). Empty = the address the browser used.
    public_api_url: str = ""
    # Public address of the web app (e.g. https://app.yourdomain.com), used in agreement signing links
    # sent by email. Empty = the address the browser used.
    public_app_url: str = ""
    # Key for encrypting saved Meta tokens. Empty = derived from JWT_SECRET.
    wa_encryption_key: str = ""
    # Bulk campaigns: messages per second (Meta allows up to 80/s; stay well under it).
    wa_campaign_rate: float = 10

    # ---------------- Google sign-in for sending email (Gmail / Google Workspace) ----------------
    # OAuth client from Google Cloud Console (type: Web application). Redirect URI to register:
    #   {PUBLIC_API_URL}/api/email/google/callback
    # Scopes used: gmail.send (send only, never reads mail) + openid email profile.
    google_client_id: str = ""
    google_client_secret: str = ""

    # ---------------- Email broadcasts ----------------
    # Pace for bulk email: emails per minute, and a default daily cap per company (Gmail allows about
    # 500/day on a free account and 2,000/day on Workspace).
    email_broadcast_per_minute: int = 20

    # ---------------- Uploads ----------------
    upload_dir: str = str(BACKEND_DIR / "uploads")
    max_upload_mb: int = 60

    # ---------------- Optional initial /owner bootstrap ----------------
    initial_owner_email: str = ""
    initial_owner_password: str = ""
    initial_owner_name: str = "Qorvex Owner"


@lru_cache
def get_settings() -> Settings:
    return Settings()
