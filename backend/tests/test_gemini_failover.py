import httpx
import pytest
from google.genai.errors import ClientError
from langchain_core.messages import AIMessageChunk
from langchain_core.prompts import ChatPromptTemplate
from langchain_core.runnables import RunnableLambda
from pydantic import BaseModel, ValidationError

from ai_pipeline.llm import GeminiFailover, LLMQuotaError, structured_chain
from app.core.config import Settings
from app.services import runtime


class Answer(BaseModel):
    text: str


class Model:
    def __init__(self, text, error=None, *, fail_after_text=False):
        self.text = text
        self.error = error
        self.fail_after_text = fail_after_text
        self.calls = 0

    def fail(self):
        if self.error is not None:
            raise RuntimeError("LangChain wrapper") from self.error

    def with_structured_output(self, schema):
        async def invoke(_prompt):
            self.calls += 1
            self.fail()
            return schema(text=self.text)

        return RunnableLambda(invoke)

    async def astream(self, _messages):
        self.calls += 1
        yield AIMessageChunk(content=[])
        if not self.fail_after_text:
            self.fail()
        yield AIMessageChunk(content=self.text)
        self.fail()


def _quota(*, daily=False):
    details = [{
        "@type": "type.googleapis.com/google.rpc.QuotaFailure",
        "violations": [{"quotaId": "GenerateRequestsPerDayPerProjectPerModel-FreeTier"}],
    }] if daily else []
    return ClientError(429, {"error": {"status": "RESOURCE_EXHAUSTED", "details": details}},
                       httpx.Response(429, headers={"Retry-After": "12"}))


async def test_structured_failover_shares_cooldown_with_stream(monkeypatch):
    clock = [100.0]
    monkeypatch.setattr("ai_pipeline.quota.monotonic", lambda: clock[0])
    primary = Model("primary", _quota())
    backup = Model("backup")
    llm = GeminiFailover((primary, backup))
    prompt = ChatPromptTemplate.from_template("{question}")
    chain = structured_chain(prompt, llm, Answer)

    assert (await chain.ainvoke({"question": "What is this?"})).text == "backup"
    assert [chunk.text async for chunk in llm.astream([])] == ["backup"]
    assert (primary.calls, backup.calls) == (1, 2)
    clock[0] += 12
    primary.error = None
    assert [chunk.text async for chunk in llm.astream([])] == ["primary"]


async def test_stream_can_switch_before_answer_text():
    primary = Model("primary", _quota())
    backup = Model("backup")
    llm = GeminiFailover((primary, backup))
    assert [chunk.text async for chunk in llm.astream([])] == ["backup"]


async def test_stream_never_switches_mid_answer_and_next_request_uses_backup():
    primary = Model("partial", _quota(), fail_after_text=True)
    backup = Model("backup")
    llm = GeminiFailover((primary, backup))
    stream = llm.astream([])
    assert (await anext(stream)).text == "partial"
    with pytest.raises(LLMQuotaError, match="mid-answer"):
        await anext(stream)
    assert backup.calls == 0
    assert [chunk.text async for chunk in llm.astream([])] == ["backup"]


async def test_daily_quota_does_not_retry_on_a_minute_retry_after(monkeypatch):
    clock = [100.0]
    monkeypatch.setattr("ai_pipeline.quota.monotonic", lambda: clock[0])
    monkeypatch.setattr("ai_pipeline.llm.seconds_until_midnight", lambda _zone: 3600.0)
    primary = Model("primary", _quota(daily=True))
    llm = GeminiFailover((primary, Model("backup", _quota())))
    with pytest.raises(LLMQuotaError, match="All Gemini"):
        await anext(llm.astream([]))
    clock[0] += 15
    with pytest.raises(LLMQuotaError, match="All Gemini"):
        await anext(llm.astream([]))
    assert primary.calls == 1


async def test_auth_errors_do_not_rotate_or_disclose_provider_details():
    primary = Model("primary", ClientError(403, {"message": "private request details"}))
    backup = Model("backup")
    with pytest.raises(RuntimeError, match=r"^Gemini rejected the request \(HTTP 403\)\.$"):
        await anext(GeminiFailover((primary, backup)).astream([]))
    assert backup.calls == 0


def test_runtime_prefers_secret_pool_and_preserves_legacy_settings(monkeypatch):
    monkeypatch.setenv("LLM_API_KEYS", '["primary-key","backup-key"]')
    monkeypatch.setenv("LLM_API_KEY", "legacy-key")
    settings = Settings(_env_file=None)
    calls = []

    def build_mock(_model, key, _timeout, attempts, _interval):
        calls.append((key, attempts))
        return Model("test")

    monkeypatch.setattr(runtime, "build_chat_model", build_mock)
    monkeypatch.setattr(runtime, "get_settings", lambda: Settings(_env_file=None))
    runtime.get_llm.cache_clear()
    try:
        assert isinstance(runtime.get_llm(), GeminiFailover)
        assert calls == [("primary-key", 1), ("backup-key", 1)]
        assert "primary-key" not in repr(settings)

        monkeypatch.delenv("LLM_API_KEYS")
        runtime.get_llm.cache_clear()
        assert isinstance(runtime.get_llm(), Model)
        assert calls[-1] == ("legacy-key", settings.llm_max_retries)
    finally:
        runtime.get_llm.cache_clear()


def test_settings_reject_duplicate_pool_slots_without_showing_secrets(monkeypatch):
    monkeypatch.setenv("LLM_API_KEYS", '["duplicate-key","duplicate-key"]')
    with pytest.raises(ValidationError, match="distinct") as error:
        Settings(_env_file=None)
    assert "duplicate-key" not in str(error.value)
