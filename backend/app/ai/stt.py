"""Speech-to-text for recorded calls.

STT_PROVIDER=local_whisper (default): faster-whisper (Whisper on CTranslate2). Free, runs offline.
- The model downloads once (to backend/models) on first use: small ~ 480 MB, medium ~ 1.5 GB.
- GPU (CUDA) is used when available; if CUDA libraries are missing it falls back to CPU.
- One transcription runs at a time so a laptop isn't overloaded.

STT_PROVIDER=gemini: the recording is converted to small 16 kHz mono Opus (any phone format: AMR, 3GP,
M4A, AAC, MP3, WAV...) and transcribed by Gemini with Rep/Customer labels. Suits small servers.
"""

from __future__ import annotations

import io
import logging
import re
import threading
from dataclasses import dataclass

from app.ai.llm import AIError
from app.core.config import get_settings

log = logging.getLogger("qorvex.ai")

_model = None
_model_desc: str | None = None
_load_lock = threading.Lock()
_run_lock = threading.Lock()


@dataclass
class Transcript:
    text: str  # "[mm:ss] sentence" lines
    language: str | None
    language_probability: float | None
    duration_sec: int
    model: str


def _compute_type(device: str) -> str:
    ct = get_settings().whisper_compute_type
    if ct != "auto":
        return ct
    return "int8_float16" if device == "cuda" else "int8"


def _load(device: str):
    from faster_whisper import WhisperModel

    s = get_settings()
    return WhisperModel(
        s.whisper_model,
        device=device,
        compute_type=_compute_type(device),
        download_root=s.whisper_models_dir,
    )


def _get_model(force_cpu: bool = False):
    global _model, _model_desc
    with _load_lock:
        if _model is not None and not force_cpu:
            return _model
        s = get_settings()
        device = "cpu" if force_cpu else s.whisper_device
        if device == "auto":
            try:
                import ctranslate2

                device = "cuda" if ctranslate2.get_cuda_device_count() > 0 else "cpu"
            except Exception:
                device = "cpu"
        try:
            _model = _load(device)
        except Exception as e:
            if device == "cuda":
                log.warning("Whisper on CUDA failed (%s); falling back to CPU", e)
                device = "cpu"
                _model = _load(device)
            else:
                raise AIError(f"Could not load Whisper model '{s.whisper_model}': {e}", retryable=False) from e
        _model_desc = f"whisper-{s.whisper_model} ({device})"
        log.info("Loaded %s", _model_desc)
        return _model


def _fmt(t: float) -> str:
    m, sec = divmod(int(t), 60)
    return f"{m:02d}:{sec:02d}"


def _run(model, path: str):
    s = get_settings()
    segments, info = model.transcribe(
        path,
        language=s.whisper_language or None,
        task="transcribe",  # keep the original language; never translate here
        beam_size=5,
        vad_filter=True,  # skip silence / hold music
        initial_prompt=s.whisper_initial_prompt or None,
        condition_on_previous_text=False,  # reduces repetition loops on long calls
    )
    lines = [f"[{_fmt(seg.start)}] {seg.text.strip()}" for seg in segments if seg.text.strip()]  # consumes the generator
    return lines, info


GEMINI_STT_PROMPT = """This is a recording of a phone sales call in India between a sales executive ("Rep") and a customer.
Transcribe everything that is said, word for word, in the order it is said.
- One line per turn, in this exact format: [mm:ss] Rep: <words>   or   [mm:ss] Customer: <words>
  where mm:ss is when that turn starts in the recording. Work out who is speaking from the conversation.
- Tamil (or other Indian language) words: write them in Roman (English) letters, the way people type Tanglish.
  English words stay in English. Keep numbers, prices, names, email addresses and dates exactly as spoken.
- Do not translate, summarise, correct or add anything. Mark unclear words as [unclear].
- Skip ringing, hold music and silence. If nobody speaks at all, output nothing.
Output ONLY the transcript lines."""

_TURN = re.compile(r"^\[\d{1,3}:\d{2}\]")


def to_speech_opus(path: str) -> tuple[bytes, int]:
    """Decode any audio file (AMR, 3GP, M4A, AAC, MP3, WAV, OGG...) to 16 kHz mono Ogg/Opus.

    Returns (ogg bytes, duration in seconds). About 9 MB per hour of call, which keeps Gemini requests small.
    """
    import av

    buf = io.BytesIO()
    samples = 0
    try:
        with av.open(path) as src:
            if not src.streams.audio:
                raise AIError("This file has no audio track.", retryable=False)
            out = av.open(buf, "w", format="ogg")
            try:
                ost = out.add_stream("libopus", rate=16000, layout="mono")
                ost.bit_rate = 24000
                resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)

                def write(frames) -> None:
                    nonlocal samples
                    for f in frames:
                        samples += f.samples
                        f.pts = None
                        for packet in ost.encode(f):
                            out.mux(packet)

                for frame in src.decode(src.streams.audio[0]):
                    write(resampler.resample(frame))
                write(resampler.resample(None))
                for packet in ost.encode(None):
                    out.mux(packet)
            finally:
                out.close()
    except AIError:
        raise
    except Exception as e:
        raise AIError("This audio file could not be decoded. Try MP3, M4A, WAV, OGG or AMR.", retryable=False) from e
    if samples == 0:
        raise AIError("This recording is empty.", retryable=False)
    return buf.getvalue(), round(samples / 16000)


def _transcribe_gemini(path: str) -> Transcript:
    from app.ai.llm import GeminiProvider, get_llm

    llm = get_llm()
    if not isinstance(llm, GeminiProvider):
        raise AIError("STT_PROVIDER=gemini needs GEMINI_API_KEY (and LLM_PROVIDER=gemini) in the backend settings.", retryable=False)
    data, duration = to_speech_opus(path)
    text = llm.transcribe_recording(
        data=data, mime_type="audio/ogg", instructions=GEMINI_STT_PROMPT, timeout_s=get_settings().stt_gemini_timeout_seconds
    )
    lines = [ln.strip() for ln in text.replace("```", "").splitlines() if ln.strip()]
    if not any(_TURN.match(ln) for ln in lines):
        raise AIError("No speech was detected in this recording.", retryable=False)
    return Transcript(text="\n".join(lines), language=None, language_probability=None, duration_sec=duration, model=f"gemini:{llm.model}")


def transcribe(path: str) -> Transcript:
    provider = get_settings().stt_provider
    if provider == "gemini":
        return _transcribe_gemini(path)
    if provider != "local_whisper":
        raise AIError("Speech-to-text is switched off (STT_PROVIDER=none). Paste a transcript instead.", retryable=False)
    with _run_lock:
        model = _get_model()
        try:
            lines, info = _run(model, path)
        except RuntimeError as e:
            # Typical on Windows when CUDA is visible but cuBLAS/cuDNN DLLs are missing.
            if "cuda" in str(e).lower() or "cublas" in str(e).lower() or "cudnn" in str(e).lower():
                log.warning("Whisper GPU run failed (%s); retrying on CPU", e)
                model = _get_model(force_cpu=True)
                lines, info = _run(model, path)
            else:
                raise AIError(f"Transcription failed: {e}") from e
        except Exception as e:
            msg = str(e)
            if "Invalid data" in msg or "could not" in msg.lower() or "codec" in msg.lower():
                raise AIError("This audio file could not be decoded. Try MP3, M4A, WAV or OGG.", retryable=False) from e
            raise AIError(f"Transcription failed: {msg[:200]}") from e

    if not lines:
        raise AIError("No speech was detected in this recording.", retryable=False)
    return Transcript(
        text="\n".join(lines),
        language=info.language,
        language_probability=round(info.language_probability, 2) if info.language_probability is not None else None,
        duration_sec=int(round(info.duration or 0)),
        model=_model_desc or get_settings().whisper_model,
    )


def transcribe_clip(path: str, *, language: str | None = None, context: str = "", wait_s: float = 20) -> tuple[str, str | None]:
    """Fast transcription of a short live-call clip (a few seconds). Returns (text, language).

    Uses greedy decoding for speed and the previous words as a prompt so sentences stay consistent
    across clips. Waits at most `wait_s` for Whisper (it may be busy with an uploaded recording).
    """
    s = get_settings()
    if s.stt_provider != "local_whisper":
        raise AIError("Speech-to-text is switched off (STT_PROVIDER=none).", retryable=False)
    if not _run_lock.acquire(timeout=wait_s):
        raise AIError("Whisper is busy with another recording. Live transcript will resume shortly.", busy=True)
    try:
        model = _get_model()
        prompt = (s.whisper_initial_prompt + " " + context[-200:]).strip() or None

        def run(m):
            segments, info = m.transcribe(
                path,
                language=language or s.whisper_language or None,
                task="transcribe",
                beam_size=1,
                vad_filter=True,
                initial_prompt=prompt,
                condition_on_previous_text=False,
            )
            return " ".join(seg.text.strip() for seg in segments if seg.text.strip()), info.language

        try:
            return run(model)
        except RuntimeError as e:
            if any(k in str(e).lower() for k in ("cuda", "cublas", "cudnn")):
                return run(_get_model(force_cpu=True))
            raise AIError(f"Transcription failed: {str(e)[:200]}") from e
        except Exception as e:
            raise AIError(f"Could not decode this audio clip: {str(e)[:200]}") from e
    finally:
        _run_lock.release()


def stt_status() -> dict:
    s = get_settings()
    if s.stt_provider == "gemini":
        ready = s.llm_provider == "gemini" and bool(s.gemini_api_key.strip())
        return {"provider": "gemini", "model": s.gemini_model, "loaded": ready, "device": "Gemini (cloud)", "configured": ready}
    return {
        "provider": s.stt_provider,
        "model": s.whisper_model if s.stt_provider == "local_whisper" else None,
        "loaded": _model is not None,
        "device": _model_desc,
        "configured": s.stt_provider == "local_whisper",
    }
