"""Enqueue worker jobs by actor name, so the API never imports the heavy ML worker code.
Actor names/queues must match backend/worker/tasks.py."""

from functools import lru_cache

import dramatiq
from dramatiq.brokers.redis import RedisBroker

from app.config import get_settings


@lru_cache
def broker() -> RedisBroker:
    b = RedisBroker(url=get_settings().redis_url)
    dramatiq.set_broker(b)
    return b


def _send(queue: str, actor: str, *args: str) -> None:
    broker().enqueue(dramatiq.Message(queue_name=queue, actor_name=actor, args=args, kwargs={}, options={}))


def enqueue_ingest(media_id: str) -> None:
    _send("ingest", "ingest_media", media_id)


def enqueue_track(track_id: str) -> None:
    _send("ingest", "process_track", track_id)


def enqueue_render(render_id: str) -> None:
    _send("render", "render_job", render_id)
