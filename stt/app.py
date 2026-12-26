"""Minimal internal speech-to-text service backed by faster-whisper (CPU int8)."""

import asyncio
from contextlib import asynccontextmanager
import logging
import os
import subprocess
import tempfile
import threading
from pathlib import Path

import numpy as np
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool
from faster_whisper import WhisperModel

logger = logging.getLogger(__name__)

MODEL_NAME = os.getenv("WHISPER_MODEL", "small")
COMPUTE_TYPE = os.getenv("WHISPER_COMPUTE_TYPE", "int8")
CPU_THREADS = int(os.getenv("WHISPER_CPU_THREADS", "6"))
DOWNLOAD_ROOT = os.getenv("WHISPER_DOWNLOAD_ROOT", "/models")
MAX_AUDIO_BYTES = int(os.getenv("MAX_AUDIO_BYTES", "1500000"))
TARGET_SAMPLE_RATE = 16000
PRELOAD_MODEL = os.getenv("WHISPER_PRELOAD", "1") != "0"

_model_lock = threading.Lock()
_model: WhisperModel | None = None
_transcribe_semaphore = asyncio.Semaphore(2)


def _get_model() -> WhisperModel:
    global _model
    if _model is None:
        with _model_lock:
            if _model is None:
                _model = WhisperModel(
                    MODEL_NAME,
                    device="cpu",
                    compute_type=COMPUTE_TYPE,
                    cpu_threads=CPU_THREADS,
                    download_root=DOWNLOAD_ROOT,
                )
    return _model


def _warmup_model_bg() -> None:
    try:
        _get_model()
        logger.info("Whisper model '%s' preloaded", MODEL_NAME)
    except Exception:
        logger.exception("Background Whisper preload failed")


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    if PRELOAD_MODEL:
        threading.Thread(target=_warmup_model_bg, daemon=True, name="whisper-warmup").start()
    yield


app = FastAPI(title="Personal Hub Local STT", version="1.0.0", lifespan=_lifespan)


def _suffix_for_content_type(content_type: str) -> str:
    ct = content_type.lower().split(";", 1)[0].strip()
    if "mp4" in ct or "m4a" in ct or "aac" in ct:
        return ".m4a"
    if "ogg" in ct or "opus" in ct:
        return ".ogg"
    if "wav" in ct:
        return ".wav"
    if "mpeg" in ct or "mp3" in ct:
        return ".mp3"
    return ".webm"


@app.get("/health")
def health():
    return {
        "status": "ok",
        "model": MODEL_NAME,
        "loaded": _model is not None,
    }


def _decode_audio_with_ffmpeg(path: str) -> np.ndarray:
    """Decode any supported audio container to 16 kHz mono float32 PCM via ffmpeg.

    Bypasses PyAV directly so newer PyAV releases (e.g. 19.x that removed the
    ``metadata_errors`` keyword argument used by faster-whisper 1.2.1) do not
    break transcription.
    """
    proc = subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            path,
            "-f",
            "f32le",
            "-ac",
            "1",
            "-ar",
            str(TARGET_SAMPLE_RATE),
            "pipe:1",
        ],
        capture_output=True,
        timeout=15,
        check=False,
    )
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", errors="replace").strip()[:200]
        logger.warning("ffmpeg decode failed (rc=%s): %s", proc.returncode, err)
        raise HTTPException(400, "Could not decode audio")
    if not proc.stdout:
        return np.zeros(0, dtype=np.float32)
    return np.frombuffer(proc.stdout, dtype=np.float32).copy()


@app.post("/transcribe")
async def transcribe(
    request: Request,
    lang: str | None = Query(default=None, max_length=10),
):
    audio_buf = bytearray()
    async for chunk in request.stream():
        if len(audio_buf) + len(chunk) > MAX_AUDIO_BYTES:
            raise HTTPException(413, "Audio too large")
        audio_buf.extend(chunk)
    if not audio_buf:
        raise HTTPException(400, "Empty audio body")

    lang_hint = (lang or "").strip().lower().split("-", 1)[0] or None
    if lang_hint not in {None, "ru", "uk", "en"}:
        lang_hint = None

    suffix = _suffix_for_content_type(request.headers.get("content-type", ""))
    tmp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
            tmp.write(audio_buf)
            tmp_path = tmp.name

        def _run_stt() -> dict[str, str]:
            audio = _decode_audio_with_ffmpeg(tmp_path)
            if audio.size == 0:
                return {"text": "", "language": lang_hint or ""}
            model = _get_model()
            segments, info = model.transcribe(
                audio,
                language=lang_hint,
                vad_filter=True,
                beam_size=2,
                condition_on_previous_text=False,
            )
            text = " ".join(seg.text.strip() for seg in segments if seg.text.strip()).strip()
            return {"text": text, "language": info.language}

        async with _transcribe_semaphore:
            return await run_in_threadpool(_run_stt)
    except HTTPException:
        raise
    except Exception:  # pragma: no cover - runtime codec/model errors
        logger.exception("Transcription failed")
        raise HTTPException(500, "Transcription failed") from None
    finally:
        if tmp_path:
            try:
                Path(tmp_path).unlink(missing_ok=True)
            except OSError:
                pass
