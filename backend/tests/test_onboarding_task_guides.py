from dataclasses import replace
from unittest.mock import AsyncMock

import pytest
from langchain_core.runnables import RunnableLambda

from ai_pipeline.onboarding_tasks import IssueInfo, PathIndex, ScoredIssue
from app.services import tasks
from app.services.qa import LLMCallError

ISSUE = IssueInfo(7, "Document checkout", "Start with checkout.py.", ["docs"], "https://example.org/7")


@pytest.mark.parametrize("mentions_fill_limit", [False, True])
async def test_related_files_prefer_mentions_then_fill_from_distinct_indexed_hits(monkeypatch, mentions_fill_limit):
    index = PathIndex(["checkout.py", "payments.py", "README.md", "notes.md"])
    issue = ISSUE
    if mentions_fill_limit:
        issue = replace(ISSUE, body="See checkout.py, payments.py and README.md.")
    search = AsyncMock(return_value=[
        {"file_path": "checkout.py"}, {"file_path": "not-indexed.py"}, {"file_path": "payments.py"},
        {"file_path": "payments.py"}, {"file_path": "README.md"}, {"file_path": "notes.md"},
    ])
    monkeypatch.setattr(tasks, "hybrid_search", search)
    session, embedder = object(), object()

    related = await tasks._related_files(session, 1, embedder, index, issue)

    assert [item["path"] for item in related] == ["checkout.py", "payments.py", "README.md"]
    if mentions_fill_limit:
        assert [item["source"] for item in related] == ["mentioned"] * 3
        search.assert_not_awaited()
    else:
        assert [item["source"] for item in related] == ["mentioned", "search", "search"]
        search.assert_awaited_once_with(session, 1, "Document checkout. Start with checkout.py.", embedder, k=8)


class GuideModel:
    def __init__(self, respond):
        self.respond = respond

    def with_structured_output(self, schema, **kwargs):
        return RunnableLambda(lambda prompt: self.respond(schema, prompt.to_string()))


async def test_issue_guides_use_first_matching_result_and_bound_field_sizes():
    picked = [(ScoredIssue(ISSUE, 10, "easy"), [{"path": "checkout.py"}])]

    def respond(schema, prompt):
        assert "Issue #7: Document checkout" in prompt
        assert "Related files: checkout.py" in prompt
        guide = {"what_to_do": "x" * 600, "where_to_start": "checkout.py", "done_when": "The flow is documented."}
        return schema(guides=[
            {"number": 99, **guide},
            {"number": 7, **guide},
            {**guide, "number": 7, "what_to_do": "Duplicate"},
        ])

    assert await tasks.explain_issues(GuideModel(respond), picked) == {
        7: {"what_to_do": "x" * 500, "where_to_start": "checkout.py", "done_when": "The flow is documented."},
    }


async def test_issue_guides_skip_empty_plans_and_wrap_model_failures():
    def fail(schema, prompt):
        raise RuntimeError("Model unavailable")

    model = GuideModel(fail)
    assert await tasks.explain_issues(model, []) == {}
    with pytest.raises(LLMCallError, match="Model unavailable"):
        await tasks.explain_issues(model, [(ScoredIssue(ISSUE, 10, "easy"), [])])
