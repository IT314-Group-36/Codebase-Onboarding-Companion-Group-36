"""LLM access through LangChain.

`build_chat_model("<provider>:<model>", ...)` returns any LangChain chat model, so switching provider/model is a
setting (LLM_MODEL=openai:gpt-5, anthropic:..., google_genai:...), plus the provider's langchain-* package.
Single-key mode uses LangChain's rate limiter, timeout, and retries.
"""
import re
from contextlib import aclosing
from zoneinfo import ZoneInfo

from google.genai.errors import APIError
from langchain.chat_models import init_chat_model
from langchain_core.exceptions import OutputParserException
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.rate_limiters import InMemoryRateLimiter
from langchain_core.runnables import Runnable, RunnableLambda
from pydantic import ValidationError

from ai_pipeline.quota import DEFAULT_COOLDOWN, QuotaCooldowns, retry_after_seconds, seconds_until_midnight


def build_chat_model(model: str, api_key: str, timeout_s: int = 60, max_retries: int = 4,
                     min_interval_s: float = 4.0) -> BaseChatModel:
    """model format: '<provider>:<model name>', e.g. 'google_genai:gemini-3.6-flash'.

    Sampling parameters (temperature, ...) are left unset on purpose: the Gemini wrapper omits them for Gemini 3+,
    where Google deprecates them.
    """
    limiter = (InMemoryRateLimiter(requests_per_second=1.0 / min_interval_s, check_every_n_seconds=0.1,
                                   max_bucket_size=1) if min_interval_s > 0 else None)
    return init_chat_model(model, api_key=api_key, timeout=timeout_s, max_retries=max_retries, rate_limiter=limiter)


class LLMQuotaError(RuntimeError):
    """All configured Gemini projects are cooling down."""


def _gemini_cooldown(error: APIError) -> float:
    headers = error.response.headers if error.response is not None else {}
    delay = retry_after_seconds(headers.get("Retry-After", ""))
    body = error.details if isinstance(error.details, dict) else {}
    body = body.get("error", body)
    details = body.get("details", []) if isinstance(body, dict) else []
    daily = False
    for detail in details or []:
        if not isinstance(detail, dict):
            continue
        if detail.get("@type") == "type.googleapis.com/google.rpc.RetryInfo":
            duration = detail.get("retryDelay")
            if isinstance(duration, str) and re.fullmatch(r"\d{1,12}(?:\.\d{1,9})?s", duration):
                delay = max(delay or 0, float(duration[:-1]))
        if detail.get("@type") == "type.googleapis.com/google.rpc.QuotaFailure":
            for violation in detail.get("violations") or []:
                if isinstance(violation, dict):
                    quota = re.sub(r"[^a-z]", "", str(violation.get("quotaId", "")).lower())
                    daily |= "perday" in quota or "daily" in quota
    if daily:
        return max(delay or 0, seconds_until_midnight(ZoneInfo("America/Los_Angeles")))
    return delay if delay is not None else DEFAULT_COOLDOWN


def stream_chunk_text(chunk) -> str:
    """Extract exactly the answer text consumed by the API stream."""
    chunk_text = getattr(chunk, "text", None)
    if isinstance(chunk_text, str) and chunk_text:
        return chunk_text
    content = getattr(chunk, "content", None)
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for block in content:
            if isinstance(block, str):
                parts.append(block)
            elif isinstance(block, dict) and block.get("type") == "text":
                value = block.get("text")
                if isinstance(value, str):
                    parts.append(value)
        return "".join(parts)
    return ""


class GeminiFailover:
    """Chat interface used by this app: streamed text and async structured output."""

    def __init__(self, models: tuple[BaseChatModel, ...]):
        self._models = models
        self._cooldowns = QuotaCooldowns("Gemini", len(models))

    def _defer_on_quota(self, slot: int, error: Exception) -> bool:
        # LangChain wraps SDK errors in its own exceptions, preserving the cause.
        sdk_error = error
        while not isinstance(sdk_error, APIError) and sdk_error.__cause__ is not None:
            sdk_error = sdk_error.__cause__
        if not isinstance(sdk_error, APIError):
            return False
        if sdk_error.code == 429 or sdk_error.status == "RESOURCE_EXHAUSTED":
            self._cooldowns.defer(slot, _gemini_cooldown(sdk_error))
            return True
        # SDK details can contain project identifiers, URLs or other private information.
        raise RuntimeError(f"Gemini rejected the request (HTTP {sdk_error.code}).") from None

    def with_structured_output(self, schema: type) -> Runnable:
        runnables = [model.with_structured_output(schema) for model in self._models]

        async def invoke(value):
            for slot in self._cooldowns.available():
                try:
                    return await runnables[slot].ainvoke(value)
                except Exception as error:
                    if not self._defer_on_quota(slot, error):
                        raise
            raise LLMQuotaError("All Gemini credentials are temporarily rate limited. Try again later.")

        return RunnableLambda(invoke)

    async def astream(self, messages):
        for slot in self._cooldowns.available():
            sent_text = False
            try:
                async with aclosing(self._models[slot].astream(messages)) as stream:
                    async for chunk in stream:
                        if stream_chunk_text(chunk):
                            sent_text = True
                            yield chunk
                return
            except Exception as error:
                if not self._defer_on_quota(slot, error):
                    raise
                if sent_text:
                    raise LLMQuotaError("Gemini was rate limited mid-answer. Please retry.") from None
        raise LLMQuotaError("All Gemini credentials are temporarily rate limited. Try again later.")


def structured_chain(prompt, llm: BaseChatModel | GeminiFailover, schema: type) -> Runnable:
    """prompt | model-with-structured-output, retried once if the model returns malformed output."""
    chain = prompt | llm.with_structured_output(schema)
    return chain.with_retry(retry_if_exception_type=(OutputParserException, ValidationError), stop_after_attempt=2)
