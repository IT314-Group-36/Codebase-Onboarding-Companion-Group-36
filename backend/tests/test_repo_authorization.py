"""Repository authorization (IDOR) checks across every repo-scoped endpoint (security test SEC-02).

The operations under test are read from the app's OpenAPI schema, so a /repos/{repo_id}/... endpoint added later is
exercised automatically. A new endpoint that forgets the ownership dependency fails here, and one with an unknown path
parameter fails loudly so this file gets updated rather than silently skipping it.

Rules enforced:
  * no session cookie                      -> 401
  * signed in, but someone else's repo     -> 404, byte-identical to the answer for a repo that does not exist
    (nothing to probe, even while the owner's repo is still indexing)
  * nested ids (conversation, task, walkthrough) only resolve through the repository that owns them
  * rejected requests change nothing, and the owner keeps full access afterwards
"""
import httpx
import pytest

from app.db.session import SessionLocal
from app.features.feature_explorer.models import FeatureWalkthrough
from app.main import app
from app.models import Repository
from tests.conftest import FakeQueue
from tests.test_api import client, index  # noqa: F401  (client is a fixture)

MISSING_REPO_ID = 999_999
SOURCE_FILE = "shop/payments.py"
COMMIT_SHA = "a" * 40
STEP_ID = "step-1"
GENERIC_BODY = {"query": "checkout", "question": "Why checkout?", "step_id": STEP_ID,
                "status": "completed", "done": True, "completed": True,
                "title": "A task someone else made", "description": "d", "difficulty": "easy"}


def _repo_scoped_operations() -> list[tuple[str, str]]:
    ops = []
    for path, item in app.openapi()["paths"].items():
        if "{repo_id}" in path:
            ops += [(method.upper(), path) for method in item if method.upper() in {"GET", "POST", "PUT", "PATCH", "DELETE"}]
    return sorted(ops, key=lambda op: (op[1], op[0]))


OPERATIONS = _repo_scoped_operations()
OP_IDS = [f"{method} {path}" for method, path in OPERATIONS]


def _headers(user_headers):
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t", headers=user_headers)


async def _send(c, method, path_template, **ids):
    """Call an operation, filling its path parameters from `ids`. Unknown parameters fail the test on purpose."""
    values = {
        "repo_id": ids["repo_id"],
        "conversation_id": ids["conversation_id"],
        "task_key": ids["task_key"],
        "walkthrough_id": ids["walkthrough_id"],
        "step_id": STEP_ID,
        "path": SOURCE_FILE,
        "index": 0,
        "sha": COMMIT_SHA,
    }
    url = path_template
    for name in [seg[1:-1] for seg in path_template.split("/") if seg.startswith("{")]:
        assert name in values, f"Add a value for the new path parameter {{{name}}} in {__file__}"
        url = url.replace("{" + name + "}", str(values[name]))
    kwargs = {"params": {"q": "x"}} if method == "GET" else {"json": GENERIC_BODY}
    return await c.request(method, url, **kwargs)


@pytest.fixture
async def world(client, git_repo, make_user):
    """Alice owns a ready repository with a conversation and a manual task. Bob is a second signed-in user."""
    rid = await index(client, git_repo)
    cid = (await client.post(f"/repos/{rid}/conversations", json={})).json()["id"]
    created = await client.post(f"/repos/{rid}/tasks", json={
        "title": "Trace how orders are persisted", "description": "Read db.py", "related_files": [SOURCE_FILE]})
    assert created.status_code == 201, created.text
    async with SessionLocal() as session:
        repo = await session.get(Repository, rid)
        walkthrough = FeatureWalkthrough(
            user_id=client.user.id, repo_id=rid, commit_sha=repo.commit_sha,
            feature_query="How does checkout work?", title="Checkout", steps=[{
                "step_id": STEP_ID, "order": 1, "title": "Checkout", "component_type": "backend",
                "what_happens": "Charge the customer.", "why_necessary": "Complete checkout.",
                "file_path": SOURCE_FILE, "start_line": 1, "end_line": 2, "completed": False,
            }],
        )
        session.add(walkthrough)
        await session.commit()
        walkthrough_id = walkthrough.id
    _, bob_headers = await make_user(github_id=2, login="bob", token="gho_testtoken")
    async with _headers(bob_headers) as bob, _headers({}) as anon:
        yield {"alice": client, "bob": bob, "anon": anon, "rid": rid, "cid": cid,
               "key": created.json()["key"], "walkthrough_id": walkthrough_id}


def _ids(w, repo_id=None):
    return {"repo_id": w["rid"] if repo_id is None else repo_id, "conversation_id": w["cid"],
            "task_key": w["key"], "walkthrough_id": w["walkthrough_id"]}


def test_the_schema_scan_found_the_repo_endpoints():
    assert len(OPERATIONS) >= 20, "OpenAPI scan found too few repo-scoped operations; the guard would be vacuous"


@pytest.mark.parametrize("method,path", OPERATIONS, ids=OP_IDS)
async def test_anonymous_requests_are_rejected(world, method, path):
    r = await _send(world["anon"], method, path, **_ids(world))
    assert r.status_code == 401, f"{method} {path} -> {r.status_code}"


@pytest.mark.parametrize("method,path", OPERATIONS, ids=OP_IDS)
async def test_other_users_get_the_same_404_as_a_missing_repo(world, method, path):
    bob = world["bob"]
    denied = await _send(bob, method, path, **_ids(world))
    missing = await _send(bob, method, path, **_ids(world, MISSING_REPO_ID))
    assert denied.status_code == 404, f"{method} {path} let another user through: {denied.status_code} {denied.text[:200]}"
    assert (denied.status_code, denied.json()) == (missing.status_code, missing.json()), \
        f"{method} {path} answers differently for someone else's repo than for a missing one"


@pytest.mark.parametrize("method,path", [op for op in OPERATIONS if op[0] == "GET"],
                         ids=[i for i, op in zip(OP_IDS, OPERATIONS) if op[0] == "GET"])
async def test_a_repo_that_is_still_indexing_does_not_leak_its_state(world, method, path):
    """Ready-only routes answer 409 to the owner of a repo that is not ready. Anyone else must still get 404, not 409."""
    async with SessionLocal() as session:
        (await session.get(Repository, world["rid"])).status = "indexing"
        await session.commit()
    denied = await _send(world["bob"], method, path, **_ids(world))
    assert denied.status_code == 404, f"{method} {path} -> {denied.status_code}"


async def test_nested_ids_only_resolve_through_their_own_repository(world, git_repo):
    """Bob owns a repo too, so repo access passes. Alice's nested IDs must still not resolve through it."""
    alice, bob, cid, key = world["alice"], world["bob"], world["cid"], world["key"]
    bobs_repo = await index(bob, git_repo)

    assert (await bob.get(f"/repos/{bobs_repo}/conversations/{cid}/messages")).status_code == 404
    assert (await bob.delete(f"/repos/{bobs_repo}/conversations/{cid}")).status_code == 404
    assert (await bob.post(f"/repos/{bobs_repo}/ask/stream", json={"question": "Where are payments handled?", "conversation_id": cid})).status_code == 404
    assert (await bob.patch(f"/repos/{bobs_repo}/tasks/{key}", json={"status": "completed"})).status_code == 404
    assert (await bob.delete(f"/repos/{bobs_repo}/tasks/{key}")).status_code == 404
    assert (await bob.patch(f"/repos/{bobs_repo}/tasks/{key}/checklist/0", json={"done": True})).status_code == 404
    assert (await bob.get(f"/repos/{bobs_repo}/conversations")).json() == []
    assert key not in [t["key"] for t in (await bob.get(f"/repos/{bobs_repo}/tasks")).json()["tasks"]]
    walkthrough_url = f"/repos/{bobs_repo}/feature-explorer/{world['walkthrough_id']}"
    assert (await bob.get(walkthrough_url)).status_code == 404
    assert (await bob.patch(f"{walkthrough_url}/steps/{STEP_ID}", json={"completed": True})).status_code == 404
    assert (await bob.post(f"{walkthrough_url}/follow-up", json={
        "step_id": STEP_ID, "question": "What happens next?",
    })).status_code == 404
    assert (await bob.delete(walkthrough_url)).status_code == 404
    assert (await bob.get(f"/repos/{bobs_repo}/feature-explorer")).json() == []

    # Alice's own objects are still there, untouched.
    assert [c["id"] for c in (await alice.get(f"/repos/{world['rid']}/conversations")).json()] == [cid]
    mine = [t for t in (await alice.get(f"/repos/{world['rid']}/tasks")).json()["tasks"] if t["key"] == key]
    assert len(mine) == 1 and mine[0]["status"] == "pending"
    own_walkthrough = await alice.get(f"/repos/{world['rid']}/feature-explorer/{world['walkthrough_id']}")
    assert own_walkthrough.status_code == 200 and own_walkthrough.json()["completed_steps"] == 0


async def test_rejected_writes_change_nothing_and_the_owner_keeps_access(world):
    alice, bob, rid, cid, key = world["alice"], world["bob"], world["rid"], world["cid"], world["key"]
    queued_jobs = len(app.state.queue.jobs)
    assert isinstance(app.state.queue, FakeQueue)

    # Every write Bob can attempt against Alice's repository.
    for method, path in OPERATIONS:
        if method != "GET":
            await _send(bob, method, path, **_ids(world))

    assert len(app.state.queue.jobs) == queued_jobs, "a rejected request still enqueued a job"
    async with SessionLocal() as session:
        repo = await session.get(Repository, rid)
        assert repo is not None and repo.status == "ready" and repo.owner_id == alice.user.id

    # Alice still reads, searches, edits and deletes her own resources.
    assert (await alice.get(f"/repos/{rid}")).status_code == 200
    assert (await alice.get(f"/repos/{rid}/files")).status_code == 200
    assert (await alice.get(f"/repos/{rid}/map")).status_code == 200
    assert (await alice.get(f"/repos/{rid}/symbols", params={"q": "charge"})).status_code == 200
    assert (await alice.get(f"/repos/{rid}/conversations/{cid}/messages")).status_code == 200
    tasks = (await alice.get(f"/repos/{rid}/tasks")).json()["tasks"]
    assert any(t["key"] == key and t["status"] == "pending" for t in tasks)
    assert (await alice.patch(f"/repos/{rid}/tasks/{key}", json={"status": "completed"})).status_code == 200
    assert (await alice.delete(f"/repos/{rid}/tasks/{key}")).status_code == 204
    assert (await alice.delete(f"/repos/{rid}/conversations/{cid}")).status_code == 204
    saved = f"/repos/{rid}/feature-explorer/{world['walkthrough_id']}"
    response = await alice.get(saved)
    assert response.status_code == 200 and response.json()["completed_steps"] == 0
    assert (await alice.patch(f"{saved}/steps/{STEP_ID}", json={"completed": True})).status_code == 200
    assert (await alice.delete(saved)).status_code == 204
    assert (await alice.delete(f"/repos/{rid}")).status_code == 204
    assert (await alice.get(f"/repos/{rid}")).status_code == 404


async def test_repo_lists_are_scoped_to_the_signed_in_user(world, git_repo):
    alice, bob = world["alice"], world["bob"]
    assert (await bob.get("/repos")).json() == []
    bobs_repo = await index(bob, git_repo)
    assert [r["id"] for r in (await bob.get("/repos")).json()] == [bobs_repo]
    assert world["rid"] in [r["id"] for r in (await alice.get("/repos")).json()]
    assert bobs_repo not in [r["id"] for r in (await alice.get("/repos")).json()]
