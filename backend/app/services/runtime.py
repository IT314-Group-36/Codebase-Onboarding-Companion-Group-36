"""Process-wide singletons: chat model and embeddings are built once, not per request."""
from functools import lru_cache

from ai_pipeline.embeddings import get_embedder as _get_embedder
from ai_pipeline.llm import GeminiFailover, build_chat_model
from app.core.config import get_settings


@lru_cache
def get_llm():
    """A chat model, or None when no API key is set (the app degrades gracefully)."""
    s = get_settings()
    if s.llm_api_keys:
        # Let the pool handle a 429 immediately rather than letting the SDK back off on that key.
        return GeminiFailover(tuple(
            build_chat_model(s.llm_model, key.get_secret_value(), s.llm_timeout_seconds, 1,
                             s.llm_min_interval_seconds)
            for key in s.llm_api_keys
        ))
    if not s.llm_api_key:
        return None
    return build_chat_model(s.llm_model, s.llm_api_key, s.llm_timeout_seconds, s.llm_max_retries,
                            s.llm_min_interval_seconds)


def get_embedder():
    """A LangChain Embeddings object."""
    s = get_settings()
    return _get_embedder(s.embed_backend, s.embed_model, s.embed_dim, cf_account_id=s.cf_account_id,
                         cf_api_token=s.cf_api_token, cf_batch_size=s.embed_cf_batch_size,
                          cf_concurrency=s.embed_cf_concurrency, cf_pooling=s.embed_cf_pooling,
                          cf_accounts=tuple(
                              (account.account_id, account.api_token.get_secret_value()) for account in s.cf_accounts
                          ))
