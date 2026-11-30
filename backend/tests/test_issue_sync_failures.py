"""Sync Issues must never get stuck: a dead worker or a job that never reports back ends as a clear, retryable failure."""
from datetime import datetime, timedelta, timezone

from app.db.session import SessionLocal
from app.main import app
from app.models import IssueSync
from app.services.issues import STALE_AFTER, sync_in_progress, sync_view
from tests.conftest import FakeQueue, api_client
from tests.test_issue_sync_auth import state, sync_env  # noqa: F401  (sync_env is a fixture)


def row(status, age=timedelta(0)):
    return IssueSync(repo_id=1, status=status, message="working", fetched=4, synced_at=None,
                     updated_at=datetime.now(timezone.utc) - age)


# ---------- sync_view / sync_in_progress (pure logic) ----------

def test_no_sync_row_means_never_synced():
    assert sync_view(None) == {"status": "never", "message": None, "fetched": 0, "synced_at": None}
    assert sync_in_progress(None) is False


def test_a_recent_running_sync_is_reported_as_it_is():
    for status in ("queued", "syncing"):
        view = sync_view(row(status, timedelta(minutes=1)))
        assert view["status"] == status and view["message"] == "working"
        assert sync_in_progress(row(status, timedelta(minutes=1))) is True


def test_a_sync_that_never_reported_back_is_shown_as_failed_and_stops_blocking():
    for status in ("queued", "syncing"):
        stale = row(status, STALE_AFTER + timedelta(minutes=1))
        view = sync_view(stale)
        assert view["status"] == "failed" and "timed out" in view["message"] and view["fetched"] == 4
        assert sync_in_progress(stale) is False                    # a new sync may start


def test_finished_syncs_keep_their_own_status_however_old():
    for status in ("ok", "failed"):
        assert sync_view(row(status, timedelta(days=3)))["status"] == status


# ---------- POST /issues/sync when the background worker cannot be reached ----------

class FlakyQueue(FakeQueue):
    """Raises like an unreachable Redis while `down` is True, then behaves like the normal fake queue."""
    down = True

    async def enqueue_job(self, name, *args):
        if self.down:
            raise ConnectionError("redis is down")
        await super().enqueue_job(name, *args)


async def test_worker_down_gives_503_and_records_a_failed_sync_that_can_be_retried(sync_env, monkeypatch):
    _, headers, rid = await sync_env()
    queue = FlakyQueue()
    monkeypatch.setattr(app.state, "queue", queue, raising=False)
    async with api_client(headers) as client:
        response = await client.post(f"/repos/{rid}/issues/sync")
        assert response.status_code == 503 and "issue sync worker" in response.json()["detail"]
        status = (await client.get(f"/repos/{rid}/issues/sync")).json()
        assert status["status"] == "failed" and "Retry" in status["message"]     # not left "queued" forever
        queue.down = False                                                         # the worker is back
        retry = await client.post(f"/repos/{rid}/issues/sync")                    # no 409: the failed row does not block
        assert retry.status_code == 202 and queue.jobs == [("sync_issues", (rid, None))]


async def test_a_running_sync_blocks_a_second_one_until_it_goes_stale(sync_env, monkeypatch):
    _, headers, rid = await sync_env()
    queue = FakeQueue()
    monkeypatch.setattr(app.state, "queue", queue, raising=False)
    async with api_client(headers) as client:
        assert (await client.post(f"/repos/{rid}/issues/sync")).status_code == 202
        assert (await client.post(f"/repos/{rid}/issues/sync")).status_code == 409
        async with SessionLocal() as session:                                      # the worker died long ago
            sync = await session.get(IssueSync, rid)
            sync.updated_at = datetime.now(timezone.utc) - STALE_AFTER - timedelta(minutes=1)
            await session.commit()
        assert (await client.get(f"/repos/{rid}/issues/sync")).json()["status"] == "failed"
        assert (await client.post(f"/repos/{rid}/issues/sync")).status_code == 202
    assert len(queue.jobs) == 2
