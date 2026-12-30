"""
Runs a BRS reconciliation on Claude or Gemini, on behalf of a signed-in user.

Why runs are background jobs rather than one long request
---------------------------------------------------------
A reconciliation takes one to three minutes, much of it with the model
thinking and nothing on the wire. A single HTTP request held open that long
is cut by the reverse proxy in production (nginx and IIS both default to
roughly 60 s of silence). So POST /api/brs/runs starts a thread and returns
at once, and the page polls GET /api/brs/runs/<id> for the stage, a character
count while the report streams in, and finally the result.

Runs live in this process's memory only. Nothing about the bank statement,
the SAP extract or the report is written to the database or to disk, and a
finished run is forgotten after RUN_TTL_SECONDS. This assumes one backend
process, which is how the app is served (waitress is multi-threaded, single
process).

The API keys are read by the request handler and passed in; the worker
thread never touches the database.
"""
import json
import logging
import threading
import time
import uuid
from dataclasses import dataclass, field

import anthropic
import requests

from app.brs_prompts import REPORT_SCHEMA, SYSTEM_PROMPT, to_gemini_schema

logger = logging.getLogger("app.brs_engine")

ENGINES = {"claude": "Claude", "gemini": "Gemini"}

CLAUDE_MODELS = {
    "claude-opus-5-5": "Opus 5.5",
    "claude-sonnet-5-5": "Sonnet 5.5",
    "claude-fable-5-2": "Fable 5.2",
}
CLAUDE_EFFORTS = ("medium", "high", "xhigh", "max")
FALLBACK_BETA = "server-side-fallback-2026-07-01"

GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta"

RUN_TTL_SECONDS = 3600
# Stages shown on the page: 0 reading files (browser), 1 sending, 2 the model
# is analysing, 3 the report is streaming in, 4 done.
STAGE_SENDING, STAGE_ANALYSING, STAGE_WRITING, STAGE_DONE = 1, 2, 3, 4


class RunCancelled(Exception):
    pass


class EngineError(Exception):
    """A failure worded for the accounts executive looking at the page."""


@dataclass
class Run:
    id: str
    user_id: str
    provider: str
    model: str
    status: str = "running"          # running | done | error | cancelled
    stage: int = STAGE_SENDING
    chars: int = 0
    started_at: float = field(default_factory=time.time)
    finished_at: float | None = None
    result: dict | None = None
    usage: dict | None = None
    served_model: str = ""
    error: str = ""
    cancel: threading.Event = field(default_factory=threading.Event)

    def to_dict(self, include_result: bool = True) -> dict:
        end = self.finished_at or time.time()
        payload = {
            "id": self.id,
            "provider": self.provider,
            "model": self.model,
            "status": self.status,
            "stage": self.stage,
            "chars": self.chars,
            "elapsedSeconds": round(end - self.started_at),
            "error": self.error,
        }
        if include_result and self.status == "done":
            payload.update({"result": self.result, "usage": self.usage, "servedModel": self.served_model})
        return payload


_runs: dict[str, Run] = {}
_lock = threading.Lock()


def _prune() -> None:
    cutoff = time.time() - RUN_TTL_SECONDS
    for run_id in [r.id for r in _runs.values() if r.finished_at and r.finished_at < cutoff]:
        _runs.pop(run_id, None)


def active_run_for(user_id: str) -> Run | None:
    with _lock:
        return next((r for r in _runs.values() if r.user_id == user_id and r.status == "running"), None)


def get_run(run_id: str) -> Run | None:
    with _lock:
        return _runs.get(run_id)


def cancel_run(run: Run) -> None:
    run.cancel.set()
    with _lock:
        if run.status == "running":
            run.status = "cancelled"
            run.error = "Cancelled."
            run.finished_at = time.time()


def start_run(*, user_id: str, provider: str, config: dict, user_message: str) -> Run:
    """config: {"key", "model", and for Claude "effort", "fallback"}."""
    run = Run(id=uuid.uuid4().hex, user_id=user_id, provider=provider, model=config["model"])
    with _lock:
        _prune()
        _runs[run.id] = run
    threading.Thread(target=_work, args=(run, config, user_message), daemon=True,
                     name=f"brs-run-{run.id[:8]}").start()
    return run


def _work(run: Run, config: dict, user_message: str) -> None:
    try:
        if run.provider == "claude":
            text, usage, served = _run_claude(run, config, user_message)
        else:
            text, usage, served = _run_gemini(run, config, user_message)
        try:
            result = json.loads(text)
        except ValueError as exc:
            raise EngineError("The AI's response wasn't valid JSON. Please run again.") from exc
        with _lock:
            if run.status != "running":
                return
            run.result, run.usage, run.served_model = result, usage, served
            run.stage, run.status, run.finished_at = STAGE_DONE, "done", time.time()
    except RunCancelled:
        return
    except Exception as exc:  # noqa: BLE001 -- everything must end up on the page
        message = friendly_error(exc, run.provider, run.model)
        if not isinstance(exc, EngineError):
            logger.exception("BRS run %s failed", run.id)
        with _lock:
            if run.status == "running":
                run.status, run.error, run.finished_at = "error", message, time.time()


# ---------------------------------------------------------------------------
# Claude
# ---------------------------------------------------------------------------

def _run_claude(run: Run, config: dict, user_message: str) -> tuple[str, dict, str]:
    client = anthropic.Anthropic(api_key=config["key"])
    params = dict(
        model=config["model"],
        max_tokens=64000,
        thinking={"type": "adaptive"},
        output_config={
            "effort": config.get("effort") or "high",
            "format": {"type": "json_schema", "schema": REPORT_SCHEMA},
        },
        system=SYSTEM_PROMPT,
        messages=[{"role": "user", "content": user_message}],
    )
    if config.get("fallback", True):
        # On a safety-classifier decline, the API re-runs the request on the
        # model Anthropic recommends for that refusal category.
        manager = client.beta.messages.stream(**params, betas=[FALLBACK_BETA], fallbacks="default")
    else:
        manager = client.messages.stream(**params)

    with manager as stream:
        run.stage = max(run.stage, STAGE_ANALYSING)
        for event in stream:
            if run.cancel.is_set():
                raise RunCancelled()
            if event.type == "content_block_delta" and getattr(event.delta, "type", "") == "text_delta":
                run.chars += len(event.delta.text)
                run.stage = STAGE_WRITING
        message = stream.get_final_message()

    if message.stop_reason == "refusal":
        details = getattr(message, "stop_details", None)
        explanation = getattr(details, "explanation", None) if details else None
        raise EngineError("Claude declined this request" + (f": {explanation}" if explanation else "."))
    if message.stop_reason == "max_tokens":
        raise EngineError("The response was cut off (output limit reached). "
                          "Try splitting the period into smaller files.")
    text = "".join(block.text for block in message.content if block.type == "text")
    usage = {"input": message.usage.input_tokens or 0, "output": message.usage.output_tokens or 0}
    return text, usage, message.model


def test_claude(key: str) -> str:
    page = anthropic.Anthropic(api_key=key, max_retries=0, timeout=20.0).models.list(limit=50)
    return f"Connected. {len(page.data)} models available to this key."


# ---------------------------------------------------------------------------
# Gemini (REST, streamed as server-sent events)
# ---------------------------------------------------------------------------

class GeminiError(Exception):
    def __init__(self, status: int, message: str = ""):
        super().__init__(message or f"HTTP {status}")
        self.status = status


def _gemini_error(response: requests.Response) -> GeminiError:
    try:
        message = response.json().get("error", {}).get("message", "")
    except ValueError:
        message = response.text[:300]
    return GeminiError(response.status_code, message)


def _run_gemini(run: Run, config: dict, user_message: str) -> tuple[str, dict, str]:
    body = {
        "systemInstruction": {"parts": [{"text": SYSTEM_PROMPT}]},
        "contents": [{"role": "user", "parts": [{"text": user_message}]}],
        "generationConfig": {
            "responseMimeType": "application/json",
            "responseSchema": to_gemini_schema(REPORT_SCHEMA),
            "maxOutputTokens": 65536,
        },
    }
    url = f"{GEMINI_BASE}/models/{requests.utils.quote(config['model'], safe='')}:streamGenerateContent?alt=sse"
    response = requests.post(url, json=body, stream=True, timeout=(20, 600),
                             headers={"x-goog-api-key": config["key"]})
    try:
        if not response.ok:
            raise _gemini_error(response)
        run.stage = max(run.stage, STAGE_ANALYSING)
        parts: list[str] = []
        finish, blocked, usage = "", "", {}
        for line in response.iter_lines(decode_unicode=True):
            if run.cancel.is_set():
                raise RunCancelled()
            if not line or not line.startswith("data:"):
                continue
            chunk = json.loads(line[5:])
            blocked = (chunk.get("promptFeedback") or {}).get("blockReason") or blocked
            candidate = (chunk.get("candidates") or [{}])[0]
            for part in (candidate.get("content") or {}).get("parts") or []:
                if part.get("text") and not part.get("thought"):
                    parts.append(part["text"])
                    run.chars += len(part["text"])
                    run.stage = STAGE_WRITING
            finish = candidate.get("finishReason") or finish
            usage = chunk.get("usageMetadata") or usage
    finally:
        response.close()

    if blocked:
        raise EngineError(f"Gemini declined this request ({blocked}).")
    if finish == "MAX_TOKENS":
        raise EngineError("The response was cut off (output limit reached). "
                          "Try splitting the period into smaller files.")
    if finish and finish != "STOP":
        raise EngineError(f"Gemini stopped early ({finish}). Please run again or switch engine.")
    tokens = {
        "input": usage.get("promptTokenCount", 0),
        "output": usage.get("candidatesTokenCount", 0) + usage.get("thoughtsTokenCount", 0),
    }
    return "".join(parts), tokens, config["model"]


_GEMINI_EXCLUDE = ("embed", "image", "tts", "audio", "live", "vision", "aqa", "robotics", "computer", "native")


def gemini_list_models(key: str) -> list[str]:
    response = requests.get(f"{GEMINI_BASE}/models", params={"pageSize": 1000},
                            headers={"x-goog-api-key": key}, timeout=20)
    if not response.ok:
        raise _gemini_error(response)
    names = []
    for model in response.json().get("models", []):
        if "generateContent" not in (model.get("supportedGenerationMethods") or []):
            continue
        name = model.get("name", "").removeprefix("models/")
        if name.startswith("gemini") and not any(x in name.lower() for x in _GEMINI_EXCLUDE):
            names.append(name)
    return names


def rank_gemini(model_id: str) -> float:
    """Prefer pro over flash over lite, newer versions, and GA over preview."""
    import re

    match = re.search(r"gemini-(\d+(?:\.\d+)?)", model_id)
    version = float(match.group(1)) if match else 0.0
    tier = 2 if "pro" in model_id else 1 if re.search(r"flash(?!-lite)", model_id) else 0
    return tier * 1000 + version * 10 + (0 if re.search(r"preview|exp", model_id) else 1)


# ---------------------------------------------------------------------------
# Errors
# ---------------------------------------------------------------------------

def friendly_error(exc: Exception, provider: str, model: str = "") -> str:
    if isinstance(exc, EngineError):
        return str(exc)
    if provider == "claude":
        if isinstance(exc, anthropic.AuthenticationError):
            return "The Claude API key was rejected (401). An administrator needs to replace it in AI Settings."
        if isinstance(exc, anthropic.PermissionDeniedError):
            return "This Claude key doesn't have access to the selected model (403). Pick another model in AI Settings."
        if isinstance(exc, anthropic.NotFoundError):
            return "Model not found (404). Pick another Claude model in AI Settings."
        if isinstance(exc, anthropic.RateLimitError):
            return "Claude rate limit reached (429). Wait a minute and try again."
        if isinstance(exc, anthropic.BadRequestError):
            if "fallback" in str(exc).lower():
                return f"{exc.message}. Set Refusal fallback to Off in AI Settings."
            return f"Claude rejected the request: {exc.message}"
        if isinstance(exc, anthropic.APIStatusError):
            if exc.status_code >= 500 or exc.status_code == 200:
                return "Claude is temporarily unavailable. Try again in a minute."
            return f"Claude error {exc.status_code}: {exc.message}"
        if isinstance(exc, anthropic.APIConnectionError):
            return "The server couldn't reach the Claude API. Check its internet connection or proxy."
    if isinstance(exc, GeminiError):
        message = str(exc)
        if exc.status == 400 and "api key" in message.lower():
            return "The Gemini API key was rejected. An administrator needs to replace it in AI Settings."
        if exc.status == 403:
            return ("This Gemini key isn't allowed to use the API (403). Check that the "
                    "Generative Language API is enabled for the key.")
        if exc.status == 404:
            return f"Gemini model “{model}” wasn't found. Use “Test & load models” in AI Settings to pick one."
        if exc.status == 429:
            return "Gemini quota or rate limit reached (429). Wait and try again, or check the plan."
        if exc.status >= 500:
            return "Gemini is temporarily unavailable. Try again in a minute."
        return f"Gemini error {exc.status}: {message}"
    if isinstance(exc, requests.RequestException):
        return "The server couldn't reach the Gemini API. Check its internet connection or proxy."
    return str(exc) or exc.__class__.__name__
