"""Stream objects from storage with HTTP Range support (iOS Safari requires it for <video>)."""

from botocore.exceptions import ClientError
from fastapi import HTTPException, Request
from fastapi.responses import StreamingResponse

from app import storage

CHUNK = 256 * 1024


def stream_object(request: Request, key: str, cache: str = "private, max-age=86400") -> StreamingResponse:
    rng = request.headers.get("range")
    try:
        obj = storage.get_stream(key, rng)
    except ClientError as e:
        code = e.response.get("Error", {}).get("Code")
        if code in ("InvalidRange", "416"):
            raise HTTPException(416, "Range not satisfiable") from e
        raise HTTPException(404, "File missing") from e

    body = obj["Body"]
    headers = {
        "Accept-Ranges": "bytes",
        "Content-Length": str(obj["ContentLength"]),
        "Cache-Control": cache,
    }
    status_code = 200
    if rng and obj.get("ContentRange"):
        headers["Content-Range"] = obj["ContentRange"]
        status_code = 206

    def iterator():
        try:
            yield from body.iter_chunks(CHUNK)
        finally:
            body.close()

    return StreamingResponse(
        iterator(),
        status_code=status_code,
        media_type=obj.get("ContentType") or "application/octet-stream",
        headers=headers,
    )
