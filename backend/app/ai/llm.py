"""LLM providers behind one small interface.

To add another provider later (Claude, OpenAI, a self-hosted model): implement `LLMProvider`,
add it to `get_llm()`, and set LLM_PROVIDER in .env. Routes and the pipeline don't change.
"""

from __future__ import annotations

import json
import logging
from typing import Protocol, TypeVar

from pydantic import BaseModel, ValidationError

from app.core.config import get_settings

log = logging.getLogger("qorvex.ai")
T = TypeVar("T", bound=BaseModel)


class AIError(Exception):
    """An AI step failed. `message` is safe to show to end users."""

    def __init__(self, message: str, *, retryable: bool = True, busy: bool = False):
        super().__init__(message)
        self.message = message
        self.retryable = retryable
        # busy = capacity problem (429/5xx/timeout/unknown model): another model may still work.
        self.busy = busy


class LLMProvider(Protocol):
    name: str
    model: str

    def generate_structured(self, *, system: str, prompt: str, schema: type[T]) -> T: ...


class GeminiProvider:
    name = "gemini"

    def __init__(self, api_key: str, models: list[str], timeout_s: int):
        from google import genai
        from google.genai import types

        self._types = types
        self.models = models
        self.model = models[0]  # updated to the model that actually answered
        # HttpOptions.timeout is in milliseconds.
        self._client = genai.Client(api_key=api_key, http_options=types.HttpOptions(timeout=timeout_s * 1000))

    def _call(self, model: str, system: str, prompt: str, schema: type[T], use_schema: bool) -> str:
        from google.genai import errors

        types = self._types
        config = types.GenerateContentConfig(
            system_instruction=system,
            response_mime_type="application/json",
            response_json_schema=schema.model_json_schema() if use_schema else None,
            temperature=0.2,
            max_output_tokens=8192,
            # Extraction needs little reasoning; "low" keeps it fast and cheap (MINIMAL isn't supported on all models).
            # Dropped in the fallback call, for models that don't accept thinking_level.
            thinking_config=types.ThinkingConfig(thinking_level=types.ThinkingLevel.LOW) if use_schema else None,
        )
        try:
            resp = self._client.models.generate_content(model=model, contents=prompt, config=config)
        except errors.ClientError as e:  # 4xx
            code = getattr(e, "code", None)
            msg = str(getattr(e, "message", "") or e)
            # Gemini reports a bad key as 400 INVALID_ARGUMENT ("API key not valid"), not 401.
            if code in (401, 403) or "api key" in msg.lower():
                raise AIError("Gemini API key is invalid or not allowed. Check GEMINI_API_KEY in backend/.env.", retryable=False) from e
            if code == 404:
                raise AIError(f"Gemini model '{model}' was not found. Check GEMINI_MODEL in backend/.env.", retryable=False, busy=True) from e
            if code == 429:
                raise AIError("Gemini rate limit / free-tier quota reached. Wait a minute and retry.", busy=True) from e
            if code == 400 and use_schema:
                raise _SchemaRejected() from e
            raise AIError(f"Gemini rejected the request ({code}): {msg[:300]}", retryable=False) from e
        except errors.ServerError as e:  # 5xx, incl. 503 "high demand" and 504 deadline
            raise AIError("Gemini is busy right now (high demand on the free tier). Please retry in a minute.", busy=True) from e
        except errors.APIError as e:
            raise AIError(f"Gemini error: {getattr(e, 'message', '') or e}") from e
        except Exception as e:  # network / timeout
            raise AIError("Could not reach Gemini (network or timeout). Check your internet and retry.", busy=True) from e

        _meter(model, resp)
        text = resp.text if resp.candidates else None
        if not text:
            reason = None
            if resp.candidates and resp.candidates[0].finish_reason:
                reason = resp.candidates[0].finish_reason
            elif resp.prompt_feedback and resp.prompt_feedback.block_reason:
                reason = resp.prompt_feedback.block_reason
            raise AIError(f"Gemini returned no content (reason: {reason or 'unknown'}).")
        return text

    def _try_model(self, model: str, system: str, prompt: str, schema: type[T]) -> T:
        try:
            text = self._call(model, system, prompt, schema, use_schema=True)
        except _SchemaRejected:
            # A 400 on the first call usually means this model rejects the JSON schema or the
            # thinking config. Retry in plain JSON mode with the schema in the prompt; Pydantic
            # validation below still guarantees the shape.
            log.warning("%s rejected the request config; retrying in plain JSON mode", model)
            schema_text = json.dumps(schema.model_json_schema())
            text = self._call(model, system, f"{prompt}\n\nReturn ONLY JSON matching this JSON Schema:\n{schema_text}", schema, use_schema=False)
        return _parse(text, schema)

    def generate_structured(self, *, system: str, prompt: str, schema: type[T]) -> T:
        """Try the primary model, then each fallback when one is busy (free-tier 503/504/429)."""
        last: AIError | None = None
        for model in self.models:
            try:
                result = self._try_model(model, system, prompt, schema)
                self.model = model
                return result
            except AIError as e:
                if not e.busy:
                    raise
                log.warning("Gemini model %s unavailable (%s); trying next model", model, e.message)
                last = e
        assert last is not None
        raise AIError(f"All configured Gemini models are busy right now ({', '.join(self.models)}). Please retry in a minute.") from last


    # Gemini accepts up to ~20 MB per request including the prompt; bigger audio goes through the Files API.
    INLINE_AUDIO_MAX = 14 * 1024 * 1024

    def transcribe_recording(self, *, data: bytes, mime_type: str, instructions: str, timeout_s: int) -> str:
        """Full transcript of a whole call recording (minutes long). Tries each model when one is busy."""
        import io

        from google.genai import errors

        types = self._types
        config = types.GenerateContentConfig(
            temperature=0,
            max_output_tokens=32768,  # a 30-minute Tamil/English call is ~10k tokens
            thinking_config=types.ThinkingConfig(thinking_level=types.ThinkingLevel.LOW),
            http_options=types.HttpOptions(timeout=timeout_s * 1000),
        )
        uploaded = None
        try:
            if len(data) <= self.INLINE_AUDIO_MAX:
                audio = types.Part.from_bytes(data=data, mime_type=mime_type)
            else:
                try:
                    uploaded = self._client.files.upload(file=io.BytesIO(data), config=types.UploadFileConfig(mime_type=mime_type))
                except Exception as e:
                    raise AIError("Could not upload the recording to Gemini. Please retry.") from e
                audio = uploaded
            last: AIError | None = None
            for model in self.models:
                try:
                    resp = self._client.models.generate_content(model=model, contents=[audio, instructions], config=config)
                except errors.ClientError as e:
                    code = getattr(e, "code", None)
                    msg = str(getattr(e, "message", "") or e)
                    if code in (401, 403) or "api key" in msg.lower():
                        raise AIError("Gemini API key is invalid or not allowed. Check GEMINI_API_KEY.", retryable=False) from e
                    if code not in (404, 429):
                        raise AIError(f"Gemini could not read this recording ({code}): {msg[:200]}", retryable=False) from e
                    last = AIError("Gemini rate limit / free-tier quota reached. Retry in a minute.", busy=True)
                except Exception:  # 5xx, network, timeout
                    last = AIError("Gemini is busy or timed out on this recording. Please retry.", busy=True)
                else:
                    _meter(model, resp)
                    self.model = model
                    cand = resp.candidates[0] if resp.candidates else None
                    if cand is not None and str(cand.finish_reason or "").endswith("MAX_TOKENS"):
                        log.warning("Gemini transcript hit the output limit; keeping the partial transcript")
                    return (resp.text or "").strip() if cand is not None else ""
                log.warning("Gemini model %s could not transcribe the recording (%s); trying next model", model, last.message)
            assert last is not None
            raise last
        finally:
            if uploaded is not None:
                try:
                    self._client.files.delete(name=uploaded.name)
                except Exception:  # it expires on its own after 48 h
                    log.warning("Could not delete uploaded recording %s from Gemini", uploaded.name)

    def transcribe_audio(self, *, data: bytes, mime_type: str, instructions: str) -> str:
        """Plain-text transcription of a short audio clip, with the same busy-model fallback."""
        from google.genai import errors

        types = self._types
        config = types.GenerateContentConfig(
            temperature=0,
            max_output_tokens=1024,
            thinking_config=types.ThinkingConfig(thinking_level=types.ThinkingLevel.LOW),
        )
        last: AIError | None = None
        for model in self.models:
            try:
                resp = self._client.models.generate_content(
                    model=model, contents=[types.Part.from_bytes(data=data, mime_type=mime_type), instructions], config=config
                )
                _meter(model, resp)
                self.model = model
                return (resp.text or "").strip() if resp.candidates else ""
            except errors.ClientError as e:
                code = getattr(e, "code", None)
                msg = str(getattr(e, "message", "") or e)
                if code in (401, 403) or "api key" in msg.lower():
                    raise AIError("Gemini API key is invalid or not allowed. Check GEMINI_API_KEY in backend/.env.", retryable=False) from e
                if code not in (404, 429):
                    raise AIError(f"Gemini could not read this audio ({code}): {msg[:200]}", retryable=False) from e
                last = AIError("Gemini rate limit / free-tier quota reached.", busy=True)
            except Exception:  # 5xx, network, timeout
                last = AIError("Gemini is busy right now.", busy=True)
            log.warning("Gemini model %s could not transcribe (%s); trying next model", model, last.message)
        assert last is not None
        raise AIError("Live transcription is busy (Gemini free-tier limit). It will resume in a few seconds.", busy=True) from last


def _meter(model: str, resp) -> None:
    """Report the tokens of a successful Gemini response to AI billing (cost per company)."""
    try:
        from app.ai import billing

        billing.record(model, getattr(resp, "usage_metadata", None))
    except Exception:  # metering must never break an AI feature
        log.exception("AI usage metering failed")


class _SchemaRejected(Exception):
    pass


def _parse(text: str, schema: type[T]) -> T:
    cleaned = text.strip()
    if cleaned.startswith("```"):  # tolerate fenced output in fallback mode
        cleaned = cleaned.strip("`")
        cleaned = cleaned[cleaned.find("{") :]
    try:
        return schema.model_validate_json(cleaned)
    except ValidationError as e:
        log.warning("LLM output failed validation: %s", e.errors()[:3])
        raise AIError("The AI response was incomplete or malformed. Please retry.") from e


def gemini_models() -> list[str]:
    s = get_settings()
    chain = [s.gemini_model.strip(), *(m.strip() for m in s.gemini_fallback_models.split(","))]
    return list(dict.fromkeys(m for m in chain if m))  # de-duplicate, keep order


def get_llm() -> LLMProvider | None:
    """Configured provider, or None when AI analysis is switched off / not configured."""
    s = get_settings()
    if s.llm_provider == "gemini" and s.gemini_api_key.strip():
        return GeminiProvider(s.gemini_api_key.strip(), gemini_models(), s.llm_timeout_seconds)
    return None


def llm_status() -> dict:
    s = get_settings()
    configured = s.llm_provider == "gemini" and bool(s.gemini_api_key.strip())
    hint = None
    if s.llm_provider == "none":
        hint = "AI analysis is switched off (LLM_PROVIDER=none)."
    elif not configured:
        hint = "Add GEMINI_API_KEY to backend/.env (free key from https://aistudio.google.com/apikey) and restart the backend."
    return {
        "provider": s.llm_provider,
        "model": s.gemini_model if s.llm_provider == "gemini" else None,
        "fallback_models": gemini_models()[1:] if s.llm_provider == "gemini" else [],
        "configured": configured,
        "free_tier": s.llm_free_tier,
        "hint": hint,
    }
