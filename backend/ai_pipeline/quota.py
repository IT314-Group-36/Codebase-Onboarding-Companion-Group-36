"""Process-local cooldowns for ordered credentials."""
import logging
from datetime import UTC, datetime, timedelta, tzinfo
from datetime import time as day_time
from email.utils import parsedate_to_datetime
from threading import Lock
from time import monotonic

log = logging.getLogger(__name__)
DEFAULT_COOLDOWN = 60.0


class QuotaCooldowns:
    def __init__(self, provider: str, count: int):
        self._provider = provider
        self._until = [0.0] * count
        self._lock = Lock()

    def available(self):
        """Check again before each attempt so concurrent calls see newly exhausted slots."""
        for slot in range(len(self._until)):
            with self._lock:
                ready = self._until[slot] <= monotonic()
            if ready:
                yield slot

    def defer(self, slot: int, seconds: float) -> None:
        now = monotonic()
        deadline = now + max(seconds, 1.0)
        with self._lock:
            was_available = self._until[slot] <= now
            self._until[slot] = max(self._until[slot], deadline)
        if was_available:
            log.info("%s credential slot %d rate limited; cooldown %.0fs", self._provider, slot + 1, seconds)


def retry_after_seconds(value: str) -> float | None:
    if not value:
        return None
    if value.isascii() and value.isdecimal() and len(value) <= 10:
        return float(value)
    try:
        retry_at = parsedate_to_datetime(value)
    except (ValueError, TypeError, OverflowError):
        return None
    return max((retry_at - datetime.now(UTC)).total_seconds(), 0) if retry_at.tzinfo else None


def seconds_until_midnight(zone: tzinfo = UTC) -> float:
    now = datetime.now(zone)
    reset = datetime.combine(now.date() + timedelta(days=1), day_time.min, tzinfo=zone)
    return (reset.astimezone(UTC) - now.astimezone(UTC)).total_seconds()
