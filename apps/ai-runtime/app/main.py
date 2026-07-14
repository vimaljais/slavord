from __future__ import annotations

import asyncio
import io
import json
import logging
import math
import os
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

import numpy as np
import soundfile as sf
import torch
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.responses import Response
from kokoro import KModel, KPipeline
from pydantic import BaseModel, Field
from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor

MODEL_ID = os.getenv("WHISPER_MODEL", "openai/whisper-large-v3-turbo")
MAX_AUDIO_BYTES = int(os.getenv("MAX_AUDIO_BYTES", str(2 * 1024 * 1024)))
KOKORO_MODEL = os.getenv("KOKORO_MODEL", "hexgrad/Kokoro-82M")
KOKORO_ENGLISH_VOICE = os.getenv("KOKORO_ENGLISH_VOICE", "af_heart")
KOKORO_HINDI_VOICE = os.getenv("KOKORO_HINDI_VOICE", "hf_alpha")
KOKORO_SPEED = float(os.getenv("KOKORO_SPEED", "1.05"))

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO").upper(), format="%(message)s")
logger = logging.getLogger("ai-runtime")


def log(event: str, **fields: Any) -> None:
    logger.info(json.dumps({"component": "ai-runtime", "event": event, **fields}))


@dataclass
class Runtime:
    model: AutoModelForSpeechSeq2Seq
    processor: AutoProcessor
    tts_pipelines: dict[str, KPipeline]
    device: torch.device
    dtype: torch.dtype
    prompt_ids: torch.Tensor


runtime: Runtime | None = None
inference_lock = asyncio.Lock()
speech_lock = asyncio.Lock()


class TranscriptionResponse(BaseModel):
    text: str
    language: str
    confidence: float
    durationMs: int


class SpeechRequest(BaseModel):
    text: str = Field(min_length=1, max_length=4_000)
    language: str | None = Field(default=None, pattern="^(en|hi)$")


@asynccontextmanager
async def lifespan(_: FastAPI):
    global runtime
    started = time.perf_counter()
    if not torch.cuda.is_available():
        raise RuntimeError(
            "ROCm GPU is unavailable. Start with HSA_ENABLE_DXG_DETECTION=1 on WSL."
        )
    device = torch.device("cuda:0")
    dtype = torch.float16
    log("model_loading", model=MODEL_ID, device=torch.cuda.get_device_name(0))
    processor = AutoProcessor.from_pretrained(MODEL_ID)
    model = AutoModelForSpeechSeq2Seq.from_pretrained(
        MODEL_ID,
        dtype=dtype,
        low_cpu_mem_usage=True,
        use_safetensors=True,
    ).to(device)
    model.eval()
    log("tts_model_loading", model=KOKORO_MODEL, device="cpu", languages=["en", "hi"])
    tts_model = KModel(repo_id=KOKORO_MODEL).to("cpu").eval()
    tts_pipelines = {
        "en": KPipeline(lang_code="a", model=tts_model, repo_id=KOKORO_MODEL),
        "hi": KPipeline(lang_code="h", model=tts_model, repo_id=KOKORO_MODEL),
    }
    prompt_ids = torch.as_tensor(
        processor.get_prompt_ids("Mac, मैक"),
        device=device,
        dtype=torch.long,
    )
    runtime = Runtime(
        model=model,
        processor=processor,
        tts_pipelines=tts_pipelines,
        device=device,
        dtype=dtype,
        prompt_ids=prompt_ids,
    )
    log(
        "model_ready",
        model=MODEL_ID,
        device=torch.cuda.get_device_name(0),
        loadMs=round((time.perf_counter() - started) * 1000),
    )
    yield
    runtime = None
    torch.cuda.empty_cache()
    log("runtime_stopped")


app = FastAPI(title="Voice Agent AI Runtime", lifespan=lifespan)


@app.get("/health")
async def health() -> dict[str, Any]:
    return {
        "status": "ready" if runtime is not None else "loading",
        "model": MODEL_ID,
        "gpu": torch.cuda.get_device_name(0) if torch.cuda.is_available() else None,
    }


@app.post("/v1/transcriptions", response_model=TranscriptionResponse)
async def transcribe(
    request: Request,
    x_session_id: str = Header(...),
    x_discord_user_id: str = Header(...),
) -> TranscriptionResponse:
    body = await request.body()
    if not body or len(body) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="Audio body is empty or too large.")
    try:
        audio, sample_rate = sf.read(io.BytesIO(body), dtype="float32", always_2d=False)
    except Exception as error:
        raise HTTPException(status_code=400, detail="Audio body must be a valid WAV file.") from error
    if sample_rate != 16_000 or audio.ndim != 1:
        raise HTTPException(status_code=400, detail="Audio must be 16 kHz mono WAV.")

    duration_ms = round((len(audio) / sample_rate) * 1000)
    started = time.perf_counter()
    log(
        "transcription_started",
        sessionId=x_session_id,
        userId=x_discord_user_id,
        durationMs=duration_ms,
        audioBytes=len(body),
    )
    async with inference_lock:
        text, confidence, language = await asyncio.to_thread(run_inference, audio)
    log(
        "transcription_completed",
        sessionId=x_session_id,
        userId=x_discord_user_id,
        durationMs=duration_ms,
        latencyMs=round((time.perf_counter() - started) * 1000),
        language=language,
        confidence=round(confidence, 4),
        textLength=len(text),
    )
    return TranscriptionResponse(
        text=text,
        language=language,
        confidence=confidence,
        durationMs=duration_ms,
    )


@app.post("/v1/speech")
async def speech(request: SpeechRequest) -> Response:
    if runtime is None:
        raise HTTPException(status_code=503, detail="Speech model is not ready.")
    started = time.perf_counter()
    log("speech_started", textLength=len(request.text))
    async with speech_lock:
        language = request.language or detect_text_language(request.text)
        wav = await asyncio.to_thread(synthesize_speech, request.text, language)
    log(
        "speech_completed",
        language=language,
        textLength=len(request.text),
        audioBytes=len(wav),
        latencyMs=round((time.perf_counter() - started) * 1000),
    )
    return Response(content=wav, media_type="audio/wav")


def synthesize_speech(text: str, language: str) -> bytes:
    if runtime is None:
        raise RuntimeError("Speech model is not ready.")
    pipeline = runtime.tts_pipelines[language]
    voice = KOKORO_HINDI_VOICE if language == "hi" else KOKORO_ENGLISH_VOICE
    chunks = [
        result.audio.detach().cpu().numpy()
        for result in pipeline(text, voice=voice, speed=KOKORO_SPEED)
        if result.audio is not None
    ]
    if not chunks:
        raise RuntimeError("Speech model returned no audio.")
    output = io.BytesIO()
    sf.write(output, np.concatenate(chunks), 24_000, format="WAV", subtype="PCM_16")
    return output.getvalue()


def detect_text_language(text: str) -> str:
    return "hi" if any("\u0900" <= character <= "\u097f" for character in text) else "en"


def run_inference(audio: np.ndarray[Any, np.dtype[np.float32]]) -> tuple[str, float, str]:
    if runtime is None:
        raise RuntimeError("Transcription model is not ready.")
    if float(np.sqrt(np.mean(np.square(audio)))) < 0.0001:
        return "", 1.0, "en"
    inputs = runtime.processor(
        audio,
        sampling_rate=16_000,
        return_attention_mask=True,
        return_tensors="pt",
    )
    input_features = inputs.input_features.to(device=runtime.device, dtype=runtime.dtype)
    attention_mask = inputs.attention_mask.to(device=runtime.device)
    with torch.inference_mode():
        generated = runtime.model.generate(
            input_features,
            attention_mask=attention_mask,
            max_new_tokens=256,
            prompt_ids=runtime.prompt_ids,
            task="transcribe",
            return_dict_in_generate=True,
            output_scores=True,
        )
        token_log_probabilities = runtime.model.compute_transition_scores(
            generated.sequences,
            generated.scores,
            normalize_logits=True,
        )
    text = runtime.processor.batch_decode(
        generated.sequences,
        skip_special_tokens=True,
    )[0].strip()
    confidence = token_confidence(token_log_probabilities)
    language = detect_transcription_language(generated.sequences[0], text)
    return text, confidence, language


def detect_transcription_language(sequence: torch.Tensor, text: str) -> str:
    if runtime is not None:
        language_ids = {
            token_id: token.removeprefix("<|").removesuffix("|>")
            for token, token_id in runtime.model.generation_config.lang_to_id.items()
        }
        for token_id in sequence.tolist():
            language = language_ids.get(token_id)
            if language in {"en", "hi"}:
                return language
    return detect_text_language(text)


def token_confidence(scores: torch.Tensor) -> float:
    if scores.numel() == 0:
        return 0.0
    mean_log_probability = scores.float().mean().item()
    return max(0.0, min(1.0, math.exp(mean_log_probability)))