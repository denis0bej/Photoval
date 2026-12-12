import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app import storage
from app.routers import admin, festivals, media, organizers, renders, search, tags, wrapped

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")


@asynccontextmanager
async def lifespan(_: FastAPI):
    from worker.vision.runtime import disable_windows_power_throttling

    disable_windows_power_throttling()  # face search runs on CPU in this process
    try:
        storage.ensure_bucket()
    except Exception:  # noqa: BLE001
        logging.getLogger(__name__).warning("object storage not reachable yet — is docker compose up?")
    yield


app = FastAPI(
    title="Photoval API",
    version="0.1.0",
    lifespan=lifespan,
    docs_url="/api/docs",
    openapi_url="/api/openapi.json",
)

for r in (
    festivals.router,
    media.router,
    search.router,
    tags.router,
    renders.router,
    wrapped.router,
    organizers.router,
    admin.router,
):
    app.include_router(r, prefix="/api")


@app.get("/api/health")
def health() -> dict:
    return {"ok": True}
