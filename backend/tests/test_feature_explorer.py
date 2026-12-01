"""Unit and API tests for Interactive Feature Explorer."""
from app.features.feature_explorer.service import _LLMStep, _ground_steps
from app.features.feature_explorer.trace_engine import (
    TraceContext,
    TracedUnit,
    classify_component,
    verify_step_connection,
)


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
    assert verify_step_connection(ctx, "service.py", None, "models.py", None)[0] is True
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
