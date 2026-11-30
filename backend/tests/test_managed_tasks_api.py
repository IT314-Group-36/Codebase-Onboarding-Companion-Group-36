"""Tasks API end to end: manual CRUD, AI generation (description, 3 per batch, difficulty, duration, checklist),
duplicate prevention and per-user persistence. The LLM is replaced by a scripted fake that records its prompts."""
import re

import httpx
import pytest
from langchain_core.runnables import RunnableLambda
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.api import deps
from app.db.session import SessionLocal
from app.main import app
from app.models import ManagedTask
from app.services import task_manager as tm
from tests.test_api import client, index  # noqa: F401  (client is a fixture)

POOL = ["Trace how orders are persisted", "Add unit tests covering card refunds", "Profile slow cart rendering",
        "Refactor receipt formatting helpers", "Harden config loading for missing keys", "Document web bundle structure",
        "Introduce retry logic around save_order", "Plan migration of checkout to async", "Audit error handling in api layer",
        "Design caching for repeated charge lookups", "Write contract tests for payment gateway",
        "Split database layer into repositories", "Explore how the web client calls the shop api",
        "Measure memory use of the order export", "Rework the refund email templates",
        "Sketch an upgrade path for the web framework", "Inventory third party licences in the project",
        "Compare polling with websockets for order status"]


def suggestion(title, days=4, checklist=("Read the module", "Write a test", "Open a pull request"), files=("shop/payments.py",), level=""):
    return tm.Suggestion(title=title, description="Read the module, then write a focused test for its main path.",
                         related_files=list(files), duration_days=days, checklist=list(checklist), difficulty=level)


class ScriptedLLM:
    """Each call returns the next scripted answer (a list of suggestions, or an exception to raise). With no script left it
    answers like a good model: one fresh task per level listed under "Levels needed". Every prompt is recorded."""

    def __init__(self, script=None):
        self.script, self.prompts, self.used = list(script or []), [], 0

    def with_structured_output(self, schema, **kwargs):
        def respond(prompt_value):
            text = prompt_value.to_string()
            self.prompts.append(text)
            if self.script:
                answer = self.script.pop(0)
                if isinstance(answer, Exception):
                    raise answer
                return tm.Suggestions(tasks=answer)
            needed = re.search(r"Levels needed: (.*)", text).group(1).split(", ")
            batch = [suggestion(POOL[(self.used + i) % len(POOL)], level=level) for i, level in enumerate(needed)]
            self.used += len(needed)
            return tm.Suggestions(tasks=batch)
        return RunnableLambda(respond)


def use_llm(llm):
    app.dependency_overrides[deps.get_llm_dep] = lambda: llm
    return llm


async def tasks(client, rid):
    r = await client.get(f"/repos/{rid}/tasks")
    assert r.status_code == 200, r.text
    return r.json()["tasks"]


async def generate(client, rid, description=None):
    return await client.post(f"/repos/{rid}/tasks/generate", json={} if description is None else {"description": description})


async def complete(client, rid, n):
    """Make sure at least n tasks are completed."""
    done = 0
    for t in await tasks(client, rid):
        if t["status"] == "completed":
            done += 1
        elif done < n:
            r = await client.patch(f"/repos/{rid}/tasks/{t['key']}", json={"status": "completed"})
            assert r.status_code == 200
            done += 1


# ---------- manual tasks ----------

async def test_manual_task_crud_and_permissions(client, git_repo):
    rid = await index(client, git_repo)
    base = await tasks(client, rid)
    assert base and all(t["status"] == "pending" for t in base)

    r = await client.post(f"/repos/{rid}/tasks", json={"title": "Document the refund flow", "description": "Write docs",
                                                       "difficulty": "easy", "related_files": ["shop/payments.py"]})
    assert r.status_code == 201, r.text
    key = r.json()["key"]
    assert key.startswith("manual-") and r.json()["source"] == "manual" and r.json()["checklist"] == []
    assert (await client.post(f"/repos/{rid}/tasks", json={"title": "Document the refund flow", "description": "dup"})).status_code == 409
    assert (await client.post(f"/repos/{rid}/tasks", json={"title": "Use a secret", "description": "x", "related_files": [".env"]})).status_code == 422
    assert (await client.post(f"/repos/{rid}/tasks", json={"title": "x", "description": "x"})).status_code == 422

    r = await client.patch(f"/repos/{rid}/tasks/{key}", json={"title": "Document the refund workflow end to end", "difficulty": "medium"})
    assert r.status_code == 200 and r.json()["difficulty"] == "medium"
    assert (await client.patch(f"/repos/{rid}/tasks/{key}", json={"status": "in-progress"})).json()["status"] == "in-progress"
    assert (await client.patch(f"/repos/{rid}/tasks/{key}", json={"status": "bogus"})).status_code == 422
    assert (await client.patch(f"/repos/{rid}/tasks/nope", json={"status": "completed"})).status_code == 404

    other = base[0]["key"]                                    # not manual: only the status can change
    assert (await client.patch(f"/repos/{rid}/tasks/{other}", json={"title": "Renamed by the user"})).status_code == 403
    assert (await client.delete(f"/repos/{rid}/tasks/{other}")).status_code == 403
    assert (await client.patch(f"/repos/{rid}/tasks/{other}", json={"status": "completed"})).json()["status"] == "completed"

    assert (await client.delete(f"/repos/{rid}/tasks/{key}")).status_code == 204
    assert key not in [t["key"] for t in await tasks(client, rid)]
    # the deleted title stays a tombstone: it cannot be re-added
    assert (await client.post(f"/repos/{rid}/tasks", json={"title": "Document the refund workflow end to end", "description": "again"})).status_code == 409
    assert (await client.delete(f"/repos/{rid}/tasks/{key}")).status_code == 404


async def test_status_survives_a_reload(client, git_repo):
    rid = await index(client, git_repo)
    first = (await tasks(client, rid))[0]["key"]
    await client.patch(f"/repos/{rid}/tasks/{first}", json={"status": "in-progress"})
    assert {t["key"]: t["status"] for t in await tasks(client, rid)}[first] == "in-progress"


# ---------- AI generation ----------

async def test_description_reaches_the_prompt_and_exactly_three_tasks_are_added(client, git_repo):
    rid = await index(client, git_repo)
    llm = use_llm(ScriptedLLM([[suggestion(POOL[0], level="easy"), suggestion(POOL[1], level="easy"),     # the model over-delivers
                                suggestion(POOL[2], level="medium"), suggestion(POOL[3], level="hard"),
                                suggestion(POOL[4], level="hard")]]))
    before = len(await tasks(client, rid))
    r = await generate(client, rid, "I know Python and Git but I have never used SQL. I want to understand the database layer.")
    assert r.status_code == 201, r.text
    assert [t["difficulty"] for t in r.json()["tasks"]] == ["easy", "medium", "hard"]
    assert len(await tasks(client, rid)) == before + 3
    assert "never used SQL" in llm.prompts[0] and "Levels needed: easy, medium, hard" in llm.prompts[0]


async def test_description_is_optional_and_length_limited(client, git_repo):
    rid = await index(client, git_repo)
    llm = use_llm(ScriptedLLM())
    assert (await client.post(f"/repos/{rid}/tasks/generate")).status_code == 201              # no body at all
    assert "Developer's description (may be empty): not provided" in llm.prompts[0]
    assert (await generate(client, rid, "x" * 1001)).status_code == 422
    assert (await generate(client, rid, "   ")).status_code == 201                            # blank counts as none


async def test_generated_tasks_have_duration_checklist_and_only_real_files(client, git_repo):
    rid = await index(client, git_repo)
    use_llm(ScriptedLLM([[suggestion(POOL[0], days=1, level="easy"), suggestion(POOL[1], days=12, checklist=[], level="medium"),
                          suggestion(POOL[2], days=2, files=("ghost/none.py", "shop/payments.py"), level="hard")]]))
    got = (await generate(client, rid, "tests")).json()["tasks"]
    assert [t["duration_days"] for t in got] == [1, 7, 2]                       # 1 and 2 days kept; 12 clamped to 7
    assert all(3 <= len(t["checklist"]) <= 8 and all(c["done"] is False for c in t["checklist"]) for t in got)
    assert got[1]["checklist"][0]["text"]                                       # empty checklist gets sensible defaults
    assert got[2]["related_files"] == [{"path": "shop/payments.py", "source": "suggested"}]
    assert {t["source"] for t in got} == {"generated"} and all(t["status"] == "pending" for t in got)
    listed = {t["key"]: t for t in await tasks(client, rid)}
    assert all(listed[t["key"]]["duration_days"] == t["duration_days"] for t in got)


async def test_database_enforces_the_one_to_seven_day_range(client, git_repo):
    rid = await index(client, git_repo)
    use_llm(ScriptedLLM())
    key = (await generate(client, rid)).json()["tasks"][0]["key"]
    async with SessionLocal() as session:
        for days in (1, 2, 7):                                  # short tasks are valid
            row = await session.scalar(select(ManagedTask).where(ManagedTask.key == key))
            row.duration_days = days
            await session.commit()
        for days in (0, -1, 8):
            row = await session.scalar(select(ManagedTask).where(ManagedTask.key == key))
            row.duration_days = days
            with pytest.raises(IntegrityError):
                await session.commit()
            await session.rollback()


async def test_duplicates_are_replaced_by_a_second_attempt_that_asks_only_for_the_missing_levels(client, git_repo):
    rid = await index(client, git_repo)
    use_llm(ScriptedLLM())
    first = (await generate(client, rid)).json()["tasks"]
    titles = [t["title"] for t in first]
    llm = use_llm(ScriptedLLM([[suggestion(titles[0], level="easy"), suggestion(titles[1].upper(), level="medium"),
                                suggestion(POOL[10], level="hard")],
                               [suggestion(POOL[11], level="easy"), suggestion(POOL[12], level="medium")]]))
    second = (await generate(client, rid)).json()["tasks"]
    assert [t["difficulty"] for t in second] == ["easy", "medium", "hard"] and len(llm.prompts) == 2
    assert "Levels needed: easy, medium, hard" in llm.prompts[0] and "Levels needed: easy, medium\n" in llm.prompts[1]
    assert {t["title"] for t in second}.isdisjoint(titles)
    all_titles = [t["title"].casefold() for t in await tasks(client, rid)]
    assert len(all_titles) == len(set(all_titles))


async def test_only_duplicates_is_a_conflict_and_changes_nothing(client, git_repo):
    rid = await index(client, git_repo)
    use_llm(ScriptedLLM())
    first = (await generate(client, rid)).json()["tasks"]
    use_llm(ScriptedLLM([[suggestion(t["title"], level=t["difficulty"]) for t in first]] * 2))
    n = len(await tasks(client, rid))
    assert (await generate(client, rid)).status_code == 409
    assert len(await tasks(client, rid)) == n


async def test_every_batch_is_one_easy_one_medium_one_hard_whatever_is_completed(client, git_repo):
    rid = await index(client, git_repo)
    llm = use_llm(ScriptedLLM())
    for batch in range(1, 5):
        r = await generate(client, rid, "tests" if batch % 2 else None)
        assert r.status_code == 201, r.text
        assert [t["difficulty"] for t in r.json()["tasks"]] == ["easy", "medium", "hard"]
        if batch == 2:
            await complete(client, rid, 4)                                       # progress does not change the mix
    assert all("Levels needed: easy, medium, hard" in p for p in llm.prompts) and len(llm.prompts) == 4
    ai = [t for t in await tasks(client, rid) if t["source"] == "generated" and t["difficulty"] in ("easy", "medium", "hard")]
    assert len([t for t in ai if t["key"].startswith("gen-") and t["title"] in {p for p in POOL}]) == 12


async def test_a_level_the_model_does_not_deliver_is_not_filled_with_a_wrong_one(client, git_repo):
    rid = await index(client, git_repo)
    llm = use_llm(ScriptedLLM([[suggestion(POOL[0], level="easy"), suggestion(POOL[1], level="medium")],
                               [suggestion(POOL[2], level="easy")]]))                 # still no hard task on the second try
    got = (await generate(client, rid)).json()["tasks"]
    assert [t["difficulty"] for t in got] == ["easy", "medium"] and len(llm.prompts) == 2
    assert "Levels needed: hard" in llm.prompts[1]


async def test_a_failure_on_the_second_attempt_keeps_what_the_first_one_produced(client, git_repo):
    rid = await index(client, git_repo)
    use_llm(ScriptedLLM([[suggestion(POOL[0], level="easy")], RuntimeError("boom")]))
    r = await generate(client, rid)
    assert r.status_code == 201 and [t["difficulty"] for t in r.json()["tasks"]] == ["easy"]


async def test_generate_more_appends_and_keeps_progress(client, git_repo):
    rid = await index(client, git_repo)
    use_llm(ScriptedLLM())
    first = (await generate(client, rid)).json()["tasks"]
    await client.patch(f"/repos/{rid}/tasks/{first[0]['key']}", json={"status": "completed"})
    await client.patch(f"/repos/{rid}/tasks/{first[1]['key']}", json={"status": "in-progress"})
    await client.patch(f"/repos/{rid}/tasks/{first[0]['key']}/checklist/0", json={"done": True})
    before = {t["key"]: (t["status"], t["checklist"]) for t in await tasks(client, rid)}
    assert (await generate(client, rid, "more please")).status_code == 201
    after = {t["key"]: (t["status"], t["checklist"]) for t in await tasks(client, rid)}
    assert len(after) == len(before) + 3 and all(after[k] == v for k, v in before.items())


async def test_llm_unavailable_or_failing_leaves_tasks_unchanged(client, git_repo):
    rid = await index(client, git_repo)
    n = len(await tasks(client, rid))
    use_llm(None)
    assert (await generate(client, rid)).status_code == 503
    use_llm(ScriptedLLM([RuntimeError("something odd")]))
    r = await generate(client, rid)
    assert r.status_code == 502 and "RuntimeError" in r.json()["detail"] and "unchanged" in r.json()["detail"]
    assert len(await tasks(client, rid)) == n


async def test_a_rate_limited_ai_gets_a_429_with_a_clear_message_and_the_cause_is_logged(client, git_repo, caplog):
    rid = await index(client, git_repo)
    n = len(await tasks(client, rid))
    use_llm(ScriptedLLM([RuntimeError("429 RESOURCE_EXHAUSTED: You exceeded your current quota")]))
    with caplog.at_level("ERROR", logger="app.services.task_manager"):
        r = await generate(client, rid, "anything")
    assert r.status_code == 429 and "rate limited or out of quota" in r.json()["detail"]
    assert "AI task generation failed" in caplog.text and "RESOURCE_EXHAUSTED" in caplog.text       # the real cause is in the log
    assert "anything" not in caplog.text                                                              # the description is not
    assert len(await tasks(client, rid)) == n


# ---------- checklist ----------

async def test_checklist_ticks_are_saved_and_independent_of_status(client, git_repo):
    rid = await index(client, git_repo)
    use_llm(ScriptedLLM())
    task = (await generate(client, rid)).json()["tasks"][0]
    key, url = task["key"], f"/repos/{rid}/tasks/{task['key']}/checklist"
    r = await client.patch(f"{url}/1", json={"done": True})
    assert r.status_code == 200 and [c["done"] for c in r.json()["checklist"]] == [False, True, False]
    assert r.json()["status"] == "pending"                                      # ticking does not move the task
    reloaded = {t["key"]: t for t in await tasks(client, rid)}[key]
    assert [c["done"] for c in reloaded["checklist"]] == [False, True, False]   # still ticked after a reload
    assert [c["text"] for c in reloaded["checklist"]] == [c["text"] for c in task["checklist"]]
    assert (await client.patch(f"{url}/1", json={"done": False})).json()["checklist"][1]["done"] is False
    assert (await client.patch(f"{url}/9", json={"done": True})).status_code == 404
    assert (await client.patch(f"{url}/-1", json={"done": True})).status_code == 404
    assert (await client.patch(f"{url}/0", json={"done": "maybe"})).status_code == 422
    assert (await client.patch(f"/repos/{rid}/tasks/nope/checklist/0", json={"done": True})).status_code == 404


async def test_other_users_cannot_see_or_change_tasks(client, git_repo, make_user):
    rid = await index(client, git_repo)
    use_llm(ScriptedLLM())
    task = (await generate(client, rid)).json()["tasks"][0]
    _, headers = await make_user(github_id=999, login="other")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t", headers=headers) as other:
        assert (await other.get(f"/repos/{rid}/tasks")).status_code == 404
        assert (await other.patch(f"/repos/{rid}/tasks/{task['key']}/checklist/0", json={"done": True})).status_code == 404
        assert (await other.post(f"/repos/{rid}/tasks/generate", json={})).status_code == 404
