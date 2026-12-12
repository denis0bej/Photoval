"""Dramatiq actors. Run: `dramatiq worker.tasks --processes 1 --threads 2` (Windows: no fork).
Actor names/queues must match app/queue.py. Heavy imports stay inside the actors."""

import logging

import dramatiq
from dramatiq.brokers.redis import RedisBroker

from app.config import get_settings

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
dramatiq.set_broker(RedisBroker(url=get_settings().redis_url))


class _NoThrottle(dramatiq.Middleware):
    """Runs in every worker process (Dramatiq spawns them): opt out of Windows EcoQoS."""

    def after_process_boot(self, broker):
        from worker.vision.runtime import disable_windows_power_throttling

        disable_windows_power_throttling()


dramatiq.get_broker().add_middleware(_NoThrottle())


@dramatiq.actor(queue_name="ingest", max_retries=1, time_limit=10 * 60 * 1000)
def ingest_media(media_id: str) -> None:
    from worker.ingest.pipeline import ingest

    ingest(media_id)


@dramatiq.actor(queue_name="ingest", max_retries=1, time_limit=5 * 60 * 1000)
def process_track(track_id: str) -> None:
    from worker.render.beats import process_track as run

    run(track_id)


@dramatiq.actor(queue_name="render", max_retries=0, time_limit=30 * 60 * 1000)
def render_job(render_id: str) -> None:
    from worker.render.job import render_job as run

    run(render_id)
