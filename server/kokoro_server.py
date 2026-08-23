"""
Kokoro-82M TTS sidecar service.

A lightweight FastAPI server that loads the Kokoro TTS pipeline once at
startup and exposes a /synthesize endpoint consumed by the Node.js backend
(server/kokoro.js). Returns base64-encoded WAV audio plus per-word timing
estimates derived from the G2P phoneme output.

Usage:
    python kokoro_server.py [--port 5005]

Requires:
    pip install -r requirements.txt
    espeak-ng installed on the system (see README / GitHub for install steps)
"""

import argparse
import base64
import io
import logging
import os
import re
import time
from contextlib import asynccontextmanager
from typing import Optional

import numpy as np
import soundfile as sf
import torch
from fastapi import FastAPI, HTTPException
# from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from kokoro import KPipeline

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------
KOKORO_PORT = int(os.environ.get("KOKORO_PORT", "5005"))
DEFAULT_VOICE = "af_heart"
SAMPLE_RATE = 24000

# Language code mapping: app lang prefix -> Kokoro lang_code
LANG_MAP = {
    "en": "a",   # American English
    "ur": "a",   # fallback to English (no Urdu in Kokoro)
    "hi": "h",   # Hindi
    "ar": "a",   # fallback to English (no Arabic in Kokoro)
    "es": "e",   # Spanish
    "fr": "f",   # French
    "it": "i",   # Italian
    "pt": "p",   # Brazilian Portuguese
    "ja": "j",   # Japanese
    "zh": "z",   # Mandarin Chinese
    "b": "b",    # British English (pass-through)
}

# Voice presets per language for auto-selection
DEFAULT_VOICES = {
    "a": "af_heart",    # American English
    "b": "bf_emma",     # British English
    "e": "ef_dora",     # Spanish
    "f": "ff_siwis",    # French
    "h": "hf_alpha",    # Hindi
    "i": "if_sara",     # Italian
    "p": "pf_dora",     # Brazilian Portuguese
    "j": "jf_alpha",    # Japanese
    "z": "zf_xiaoxiao", # Mandarin Chinese
}

logging.basicConfig(level=logging.INFO, format="[kokoro] %(message)s")
log = logging.getLogger("kokoro")

# ---------------------------------------------------------------------------
# Pipeline (loaded once at startup)
# ---------------------------------------------------------------------------
pipeline: Optional[KPipeline] = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    global pipeline
    log.info("Loading Kokoro TTS pipeline (lang_code='a') ...")
    t0 = time.time()
    pipeline = KPipeline(lang_code="a")
    log.info(f"Pipeline loaded in {time.time() - t0:.1f}s")
    yield
    log.info("Shutting down Kokoro sidecar.")


app = FastAPI(title="Kokoro TTS Sidecar", lifespan=lifespan)

# app.add_middleware(
#     CORSMiddleware,
#     allow_origins=["*"],
#     allow_methods=["*"],
#     allow_headers=["*"],
# )


# ---------------------------------------------------------------------------
# Request / Response models
# ---------------------------------------------------------------------------
class SynthesizeRequest(BaseModel):
    text: str
    voice: Optional[str] = None          # e.g. "af_heart", "bm_george"
    lang: Optional[str] = None           # e.g. "en", "hi", "es"
    speed: float = 1.0
    # When true, estimate per-word timing from G2P phoneme output
    include_word_timing: bool = True


class WordTiming(BaseModel):
    word: str
    start: float   # seconds
    end: float     # seconds


class SynthesizeResponse(BaseModel):
    audio: str          # base64-encoded WAV
    sample_rate: int
    duration: float     # seconds
    word_timings: list[WordTiming]
    voice: str
    lang_code: str


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def resolve_lang_code(lang: Optional[str]) -> str:
    """Map app language prefix to Kokoro lang_code."""
    if not lang:
        return "a"
    prefix = lang[:2].lower()
    return LANG_MAP.get(prefix, "a")


def resolve_voice(voice: Optional[str], lang_code: str) -> str:
    """Pick a voice: explicit name, or default for the language."""
    if voice:
        return voice
    return DEFAULT_VOICES.get(lang_code, DEFAULT_VOICE)


def estimate_word_timings(text: str, audio: np.ndarray, sr: int, phonemes: str) -> list[WordTiming]:
    """
    Estimate per-word start/end times from audio duration and text.
    
    Kokoro doesn't provide explicit word boundary events like Edge TTS.
    We use a character-proportional spread over the audio duration as a
    reasonable approximation for lip-sync timing.
    """
    words = re.findall(r"[\w''-]+|[^\w\s]", text)
    if not words:
        return []

    total_chars = sum(len(w) for w in words) or 1
    duration = len(audio) / sr
    timings = []
    t = 0.0

    for word in words:
        word_duration = (len(word) / total_chars) * duration
        timings.append(WordTiming(word=word, start=round(t, 4), end=round(t + word_duration, 4)))
        t += word_duration

    return timings


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------
@app.get("/health")
async def health():
    return {
        "status": "ok",
        "pipeline_loaded": pipeline is not None,
        "device": "cuda" if torch.cuda.is_available() else "cpu",
    }


@app.post("/synthesize", response_model=SynthesizeResponse)
async def synthesize(req: SynthesizeRequest):
    global pipeline
    if pipeline is None:
        raise HTTPException(status_code=503, detail="Pipeline not loaded yet")

    text = req.text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="text is required")

    lang_code = resolve_lang_code(req.lang)
    voice = resolve_voice(req.voice, lang_code)

    # If the voice is for a different language, re-init the pipeline
    # (Kokoro pipelines are lang-specific)
    if pipeline.lang_code != lang_code:
        log.info(f"Switching pipeline: {pipeline.lang_code} -> {lang_code}")
        pipeline = KPipeline(lang_code=lang_code)

    try:
        t0 = time.time()
        audio_chunks = []
        all_phonemes = []

        generator = pipeline(text, voice=voice, speed=req.speed, split_pattern=r"\n+")
        for gs, ps, audio_tensor in generator:
            # audio_tensor is a torch.Tensor at 24kHz
            if isinstance(audio_tensor, torch.Tensor):
                arr = audio_tensor.cpu().numpy()
            else:
                arr = np.array(audio_tensor)
            audio_chunks.append(arr)
            if ps:
                all_phonemes.append(ps)

        if not audio_chunks:
            raise HTTPException(status_code=502, detail="Kokoro produced no audio")

        audio = np.concatenate(audio_chunks)
        elapsed = time.time() - t0

        # Encode to WAV in memory
        buf = io.BytesIO()
        sf.write(buf, audio, SAMPLE_RATE, format="WAV", subtype="PCM_16")
        wav_b64 = base64.b64encode(buf.getvalue()).decode("ascii")

        # Word timings
        word_timings = []
        if req.include_word_timing:
            word_timings = estimate_word_timings(text, audio, SAMPLE_RATE, " ".join(all_phonemes))

        duration = round(len(audio) / SAMPLE_RATE, 4)
        log.info(f"Synthesized {len(text)} chars -> {duration}s audio in {elapsed:.2f}s (voice={voice})")

        return SynthesizeResponse(
            audio=wav_b64,
            sample_rate=SAMPLE_RATE,
            duration=duration,
            word_timings=word_timings,
            voice=voice,
            lang_code=lang_code,
        )

    except HTTPException:
        raise
    except Exception as e:
        log.error(f"Synthesis failed: {e}")
        raise HTTPException(status_code=500, detail=str(e))


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------
if __name__ == "__main__":
    import uvicorn

    parser = argparse.ArgumentParser(description="Kokoro TTS sidecar")
    parser.add_argument("--port", type=int, default=KOKORO_PORT, help="Port to listen on")
    parser.add_argument("--host", type=str, default="127.0.0.1", help="Bind address")
    args = parser.parse_args()

    log.info(f"Starting Kokoro TTS sidecar on {args.host}:{args.port}")
    uvicorn.run(app, host=args.host, port=args.port, log_level="info")
