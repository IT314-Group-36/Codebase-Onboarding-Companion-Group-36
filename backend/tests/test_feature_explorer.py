"""Unit and API tests for Interactive Feature Explorer."""
import asyncio
import re
from unittest.mock import AsyncMock

from sqlalchemy import update

from app.api import deps
from app.core.config import get_settings
from app.db.session import SessionLocal
from app.features.feature_explorer import trace_engine
from app.features.feature_explorer.service import _ground_steps, _LLMFollowUp, _LLMStep, _LLMWalkthrough
from app.features.feature_explorer.trace_engine import (
    TraceContext,
    TracedUnit,
    classify_component,
    verify_step_connection,
)
from app.main import app
from app.models import Repository
from app.services.storage import storage_usage_bytes
from tests.test_api import FakeLLM, client, index  # noqa: F401  (client is a fixture)


class WalkthroughLLM(FakeLLM):
    def _respond(self, schema, prompt):
        if schema is _LLMWalkthrough:
            excerpts = re.findall(r"file_path=(.*?) \| layer=(\w+).*? \| lines (\d+)-(\d+)", prompt)
            return schema(
                title="Checkout walkthrough",
                summary="Trace the implementation of checkout.",
                steps=[
                    _LLMStep(title=f"Read {path}", component_type=layer, what_happens="Read the implementation.",
                             why_necessary="Understand checkout.", file_path=path, start_line=start, end_line=end)
                    for path, layer, start, end in excerpts[:2]
                ],
            )
        if schema is _LLMFollowUp:
            path, start, end = re.search(r"\[1\] (.+?) lines (\d+)-(\d+)", prompt).groups()
            return schema(answer="The checkout handler forwards the payment.", citations=[
                {"path": path, "start_line": start, "end_line": end},
                {"path": "made-up.py", "start_line": 1, "end_line": 2},
                {"path": path, "start_line": start, "end_line": int(end) + 10_000},
            ])
        return super()._respond(schema, prompt)


async def generate(client, base):
    response = await client.post(f"{base}/generate", json={"query": "How does checkout run?"})
    assert response.status_code == 201, response.text
    return response.json()


def test_classify_component_layers():
    assert classify_component("frontend/src/pages/ExplorerPage.jsx") == "frontend"
    assert classify_component("backend/app/api/repos.py") == "api"
    assert classify_component("backend/ai_pipeline/llm.py") == "ai_pipeline"
    assert classify_component("backend/app/models.py") == "database"
    assert classify_component("backend/app/services/indexing.py", "index_repo") == "backend"


def test_verify_step_connection_distinguishes_verified_and_inferred():
    ctx = TraceContext(
        query="How does indexing work?",
        call_edge_set={("api.py::trigger", "service.py::run_index")},
        import_edge_set={("service.py", "models.py")},
    )
    assert verify_step_connection(ctx, "api.py", "api.py::trigger", "service.py", "service.py::run_index")[0] is True
    assert verify_step_connection(ctx, "service.py", None, "models.py", None)[0] is False
    assert verify_step_connection(ctx, "api.py", "api.py::trigger", "api.py", "api.py::unrelated")[0] is False
    assert verify_step_connection(ctx, "frontend.jsx", None, "other.py", None)[0] is False


def test_ground_steps_rejects_fabricated_files_and_clamps_lines():
    unit = TracedUnit(
        file_path="backend/app/services/indexing.py",
        symbol_uid="backend/app/services/indexing.py::run_index",
        symbol_name="run_index",
        component_type="backend",
        start_line=10,
        end_line=45,
        score=0.9,
        content="def run_index(): pass",
    )
    ctx = TraceContext(
        query="indexing",
        units=[unit],
        verified_files={"backend/app/services/indexing.py"},
        chunks_by_file={"backend/app/services/indexing.py": [unit]},
    )

    llm_steps = [
        _LLMStep(
            title="Fabricated step",
            component_type="api",
            what_happens="Does something",
            why_necessary="Needed",
            file_path="nonexistent/fake.py",
            symbol_name="fake_fn",
            start_line=1,
            end_line=10,
            connection_to_next=None,
        ),
        _LLMStep(
            title="Real indexing step",
            component_type="backend",
            what_happens="Runs indexing pipeline.",
            why_necessary="Builds code index.",
            file_path="backend/app/services/indexing.py",
            symbol_name="run_index",
            start_line=1,
            end_line=999,
            connection_to_next=None,
        ),
    ]

    grounded = _ground_steps(ctx, llm_steps)
    assert len(grounded) == 1
    assert grounded[0]["file_path"] == "backend/app/services/indexing.py"
    assert grounded[0]["start_line"] == 10
    assert grounded[0]["end_line"] == 45
    assert grounded[0]["relationship_type"] == "none"
    assert grounded[0]["evidence_note"] is None


def test_ground_steps_falls_back_to_ordered_evidence_without_claiming_imports_are_calls():
    caller = TracedUnit("routes.py", "route", "checkout", "api", 5, 12, 0.9, "")
    service = TracedUnit("payments.py", "charge", "charge", "backend", 20, 30, 0.8, "")
    storage = TracedUnit("models.py", None, None, "database", 2, 8, 0.6, "")
    ctx = TraceContext(
        query="checkout",
        units=[caller, service, storage],
        call_edge_set={("route", "charge")},
        import_edge_set={("payments.py", "models.py")},
    )

    grounded = _ground_steps(ctx, [])

    assert [step["step_id"] for step in grounded] == ["step-1", "step-2", "step-3"]
    assert [step["file_path"] for step in grounded] == ["routes.py", "payments.py", "models.py"]
    assert [(step["start_line"], step["end_line"]) for step in grounded] == [(5, 12), (20, 30), (2, 8)]
    assert [step["relationship_type"] for step in grounded] == ["verified", "inferred", "none"]
    assert grounded[0]["evidence_note"] == "Verified call edge: route -> charge"
    assert "does not establish a call" in grounded[1]["evidence_note"]
    assert grounded[-1]["connection_to_next"] is None


async def test_walkthrough_without_retrieval_evidence_is_saved_without_a_model_call(client, git_repo, monkeypatch):
    rid = await index(client, git_repo)
    base = f"/repos/{rid}/feature-explorer"
    llm = WalkthroughLLM(fail=True)
    app.dependency_overrides[deps.get_llm_dep] = lambda: llm
    monkeypatch.setattr(trace_engine, "hybrid_search", AsyncMock(return_value=[]))

    walkthrough = await generate(client, base)

    assert llm.calls == []
    assert walkthrough["steps"] == []
    assert walkthrough["source_references"] == []
    assert "Insufficient indexed source evidence" in walkthrough["limitations"]
    assert (await client.get(f"{base}/{walkthrough['id']}")).json() == walkthrough


async def test_walkthrough_and_followup_report_model_failures_without_losing_saved_progress(client, git_repo):
    rid = await index(client, git_repo)
    base = f"/repos/{rid}/feature-explorer"
    app.dependency_overrides[deps.get_llm_dep] = WalkthroughLLM
    walkthrough = await generate(client, base)
    saved_url = f"{base}/{walkthrough['id']}"
    question = {"step_id": walkthrough["steps"][0]["step_id"], "question": "Why is this needed?"}

    app.dependency_overrides[deps.get_llm_dep] = lambda: None
    assert (await client.post(f"{base}/generate", json={"query": "How does checkout run?"})).status_code == 503
    assert (await client.post(f"{saved_url}/follow-up", json=question)).status_code == 503

    app.dependency_overrides[deps.get_llm_dep] = lambda: FakeLLM(fail=True)
    failed_walkthrough = await client.post(f"{base}/generate", json={"query": "How does checkout run?"})
    failed_followup = await client.post(f"{saved_url}/follow-up", json=question)
    assert failed_walkthrough.status_code == 502
    assert "Could not generate the walkthrough." in failed_walkthrough.json()["detail"]
    assert failed_followup.status_code == 502
    assert "Could not answer the follow-up." in failed_followup.json()["detail"]
    assert [row["id"] for row in (await client.get(base)).json()] == [walkthrough["id"]]
    assert (await client.get(saved_url)).json() == walkthrough


async def test_walkthrough_lifecycle_and_step_citations(client, git_repo):
    rid = await index(client, git_repo)
    app.dependency_overrides[deps.get_llm_dep] = WalkthroughLLM
    base = f"/repos/{rid}/feature-explorer"
    assert (await client.post(f"{base}/generate", json={"query": "  "})).status_code == 422
    assert (await client.get(base)).json() == []
    walkthrough = await generate(client, base)
    url = f"{base}/{walkthrough['id']}"
    assert len(walkthrough["commit_sha"]) == 40
    assert walkthrough["title"] == "Checkout walkthrough"
    assert len(walkthrough["steps"]) == 2
    assert walkthrough["steps"][-1]["relationship_type"] == "none"
    assert (await client.get(url)).json() == walkthrough
    assert (await client.get(base)).json()[0]["id"] == walkthrough["id"]

    step_id = walkthrough["steps"][0]["step_id"]
    assert (await client.patch(f"{url}/steps/missing", json={"completed": True})).status_code == 404
    response = await client.patch(f"{url}/steps/{step_id}", json={"completed": True})
    assert response.status_code == 200 and response.json()["completed_steps"] == 1
    assert (await client.get(url)).json()["steps"][0]["completed"] is True
    assert (await client.get(base)).json()[0]["completed_steps"] == 1

    follow_up = f"{url}/follow-up"
    body = {"step_id": step_id, "question": "Why is this needed?"}
    assert (await client.post(follow_up, json={**body, "step_id": "missing"})).status_code == 404
    assert (await client.post(follow_up, json={**body, "question": "  "})).status_code == 422
    response = await client.post(follow_up, json=body)
    assert response.status_code == 200, response.text
    assert response.json()["answer"] == "The checkout handler forwards the payment."
    assert len(response.json()["citations"]) == 1
    assert (await client.delete(url)).status_code == 204
    assert (await client.get(url)).status_code == 404
    assert (await client.get(base)).json() == []


async def test_concurrent_completion_keeps_both_updates(client, git_repo):
    rid = await index(client, git_repo)
    app.dependency_overrides[deps.get_llm_dep] = WalkthroughLLM
    base = f"/repos/{rid}/feature-explorer"
    walkthrough = await generate(client, base)
    url = f"{base}/{walkthrough['id']}"
    responses = await asyncio.gather(*(
        client.patch(f"{url}/steps/{step['step_id']}", json={"completed": True})
        for step in walkthrough["steps"]
    ))
    assert [response.status_code for response in responses] == [200, 200]
    assert (await client.get(url)).json()["completed_steps"] == 2


async def test_stale_walkthrough_keeps_progress_but_rejects_followup(client, git_repo):
    rid = await index(client, git_repo)
    app.dependency_overrides[deps.get_llm_dep] = WalkthroughLLM
    base = f"/repos/{rid}/feature-explorer"
    walkthrough = await generate(client, base)
    url = f"{base}/{walkthrough['id']}"
    async with SessionLocal() as session:
        await session.execute(update(Repository).where(Repository.id == rid).values(commit_sha="0" * 40))
        await session.commit()

    step_id = walkthrough["steps"][0]["step_id"]
    response = await client.post(f"{url}/follow-up", json={"step_id": step_id, "question": "Why this step?"})
    assert response.status_code == 409
    assert (await client.get(url)).json()["commit_sha"] == walkthrough["commit_sha"]
    assert (await client.patch(f"{url}/steps/{step_id}", json={"completed": True})).status_code == 200


async def test_walkthrough_pagination_and_storage_budget(client, git_repo, monkeypatch):
    rid = await index(client, git_repo)
    app.dependency_overrides[deps.get_llm_dep] = WalkthroughLLM
    base = f"/repos/{rid}/feature-explorer"
    async with SessionLocal() as session:
        before = await storage_usage_bytes(session)
    first, second = await generate(client, base), await generate(client, base)
    assert [row["id"] for row in (await client.get(base, params={"limit": 1})).json()] == [second["id"]]
    page = await client.get(base, params={"limit": 1, "before_id": second["id"]})
    assert [row["id"] for row in page.json()] == [first["id"]]
    assert (await client.get(base, params={"limit": 51})).status_code == 422
    async with SessionLocal() as session:
        used = await storage_usage_bytes(session)
    assert used > before
    monkeypatch.setattr(get_settings(), "storage_budget_bytes", used)
    response = await client.post(f"{base}/generate", json={"query": "How does checkout run?"})
    assert response.status_code == 503
    assert (await client.delete(f"{base}/{second['id']}")).status_code == 204
    async with SessionLocal() as session:
        assert before < await storage_usage_bytes(session) < used
