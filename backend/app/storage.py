"""Object storage (MinIO locally, S3/R2 in prod — env change only). The bucket is private;
everything is served through the API so privacy checks happen in one place."""

from functools import lru_cache
from pathlib import Path
from typing import BinaryIO

import boto3
from botocore.client import Config
from botocore.exceptions import ClientError

from app.config import get_settings


@lru_cache
def client():
    s = get_settings()
    return boto3.client(
        "s3",
        endpoint_url=s.s3_endpoint,
        aws_access_key_id=s.s3_access_key,
        aws_secret_access_key=s.s3_secret_key,
        config=Config(signature_version="s3v4", s3={"addressing_style": "path"}),
        region_name="us-east-1",
    )


def bucket() -> str:
    return get_settings().s3_bucket


def ensure_bucket() -> None:
    try:
        client().head_bucket(Bucket=bucket())
    except ClientError:
        client().create_bucket(Bucket=bucket())


def put_bytes(key: str, data: bytes, content_type: str) -> None:
    client().put_object(Bucket=bucket(), Key=key, Body=data, ContentType=content_type)


def put_file(key: str, fileobj: BinaryIO, content_type: str) -> None:
    client().upload_fileobj(fileobj, bucket(), key, ExtraArgs={"ContentType": content_type})


def put_path(key: str, path: Path, content_type: str) -> None:
    client().upload_file(str(path), bucket(), key, ExtraArgs={"ContentType": content_type})


def get_bytes(key: str) -> bytes:
    return client().get_object(Bucket=bucket(), Key=key)["Body"].read()


def download(key: str, path: Path) -> Path:
    client().download_file(bucket(), key, str(path))
    return path


def get_stream(key: str, byte_range: str | None = None) -> dict:
    """Returns the raw get_object response (Body, ContentLength, ContentRange, ContentType)."""
    kwargs = {"Bucket": bucket(), "Key": key}
    if byte_range:
        kwargs["Range"] = byte_range
    return client().get_object(**kwargs)


def head(key: str) -> dict:
    return client().head_object(Bucket=bucket(), Key=key)


def delete_prefix(prefix: str) -> None:
    c = client()
    resp = c.list_objects_v2(Bucket=bucket(), Prefix=prefix)
    objs = [{"Key": o["Key"]} for o in resp.get("Contents", [])]
    if objs:
        c.delete_objects(Bucket=bucket(), Delete={"Objects": objs})
