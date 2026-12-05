"""A small async client for the imgcompress REST API (/api/v1).

It calls the same routes as the web UI: start a job with the files, poll it,
download each result. Nothing here knows about MCP, so it can be tested on
its own. The job token travels only in the X-Job-Token header and the API key
only in the Authorization header; neither is logged or put in a message.
"""

from __future__ import annotations

import os
from collections.abc import Mapping, Sequence
from contextlib import ExitStack
from dataclasses import dataclass
from pathlib import Path
from typing import Any, BinaryIO
from urllib.parse import quote

import httpx2

API_PREFIX = "/api/v1"
DEFAULT_URL = "http://localhost:3001"
URL_ENV = "IMGCOMPRESS_URL"
API_KEY_ENV = "IMGCOMPRESS_API_KEY"

JOB_TOKEN_HEADER = "X-Job-Token"
FINISHED_STATUSES = frozenset({"done", "failed", "canceled"})

# Big uploads and downloads may be slow, but a stalled connection must not hang a tool call forever.
_TIMEOUT = httpx2.Timeout(120.0, connect=10.0)
# POST /jobs answers once the container has stored every upload, which takes a while for big files.
_UPLOAD_TIMEOUT = httpx2.Timeout(120.0, connect=10.0, read=600.0)
# A reverse proxy answers these while the container is down or restarting; imgcompress itself never does.
_GATEWAY_STATUSES = frozenset({502, 503, 504})


class ImgcompressError(Exception):
    """A problem the model can act on, worded for it: what went wrong and what to do."""


class UnreachableError(ImgcompressError):
    """No answer from imgcompress: the container is down or restarting, or the URL is wrong."""


@dataclass(frozen=True)
class Settings:
    url: str = DEFAULT_URL
    api_key: str | None = None

    @classmethod
    def from_env(cls, environ: Mapping[str, str] = os.environ) -> Settings:
        return cls(
            url=(environ.get(URL_ENV) or "").strip() or DEFAULT_URL,
            api_key=(environ.get(API_KEY_ENV) or "").strip() or None,
        )

    @property
    def api_base(self) -> str:
        """The /api/v1 address. The app's address works with or without /api/v1 at the end, and without http://."""
        base = self.url.rstrip("/")
        if "://" not in base:
            base = f"http://{base}"
        if base.endswith(API_PREFIX):
            base = base[: -len(API_PREFIX)]
        return base + API_PREFIX


@dataclass(frozen=True)
class Job:
    id: str
    token: str


class ImgcompressApi:
    def __init__(self, settings: Settings, transport: httpx2.AsyncBaseTransport | None = None):
        headers = {"Authorization": f"Bearer {settings.api_key}"} if settings.api_key else {}
        self._settings = settings
        self._client = httpx2.AsyncClient(
            base_url=settings.api_base, headers=headers, timeout=_TIMEOUT, transport=transport
        )

    async def __aenter__(self) -> ImgcompressApi:
        return self

    async def __aexit__(self, *exc_info: object) -> None:
        await self._client.aclose()

    async def info(self) -> dict[str, Any]:
        return self._json(await self._request("GET", "/info"))

    async def formats(self) -> dict[str, Any]:
        return self._json(await self._request("GET", "/formats"))

    async def upscale_models(self) -> dict[str, Any]:
        return self._json(await self._request("GET", "/models/upscale"))

    async def start_job(self, files: Sequence[Path], fields: Mapping[str, str]) -> tuple[Job, dict[str, Any]]:
        """POST /jobs. The files are streamed from disk, not read into memory first."""
        with ExitStack() as stack:
            uploads = [("files[]", (path.name, stack.enter_context(path.open("rb")))) for path in files]
            response = await self._request("POST", "/jobs", data=dict(fields), files=uploads, timeout=_UPLOAD_TIMEOUT)
            state = self._json(response)
        return Job(id=state["id"], token=state["token"]), state

    async def job_status(self, job: Job) -> dict[str, Any]:
        return self._json(await self._request("GET", _job_path(job), headers=_job_headers(job)))

    async def cancel_job(self, job: Job) -> None:
        # 409: the job ended on its own in the meantime, so there is nothing left to stop.
        await self._request("POST", f"{_job_path(job)}/cancel", headers=_job_headers(job), allowed=(409,))

    async def download(self, job: Job, name: str, target: BinaryIO) -> int:
        """Streams one result of a finished job into ``target``; returns the number of bytes."""
        path = f"{_job_path(job)}/files/" + "/".join(quote(part, safe="") for part in name.split("/"))
        try:
            async with self._client.stream("GET", path, headers=_job_headers(job)) as response:
                if response.is_error or response.is_redirect:
                    await response.aread()
                    raise self._status_error(response)
                written = 0
                async for chunk in response.aiter_bytes():
                    target.write(chunk)
                    written += len(chunk)
                return written
        except httpx2.TransportError as error:
            raise self._unreachable(error) from error

    async def _request(
        self, method: str, path: str, *, allowed: tuple[int, ...] = (), **kwargs: Any
    ) -> httpx2.Response:
        try:
            response = await self._client.request(method, path, **kwargs)
        except httpx2.TransportError as error:
            raise self._unreachable(error) from error
        if response.is_redirect or (response.is_error and response.status_code not in allowed):
            raise self._status_error(response)
        return response

    def _json(self, response: httpx2.Response) -> dict[str, Any]:
        try:
            body = response.json()
        except ValueError:
            body = None
        if not isinstance(body, dict):
            raise ImgcompressError(
                f"{self._settings.api_base} did not answer with JSON. "
                f"Check that {URL_ENV} is the address of imgcompress 1.1.0 or newer."
            )
        return body

    def _unreachable(self, error: Exception) -> UnreachableError:
        reason = str(error) or type(error).__name__
        return UnreachableError(
            f"Cannot reach imgcompress at {self._settings.api_base} ({reason}). "
            f"Check that the container is running and that {URL_ENV} is its address."
        )

    def _status_error(self, response: httpx2.Response) -> ImgcompressError:
        base = self._settings.api_base
        status = f"{response.status_code} {response.reason_phrase}"
        if response.is_redirect:
            # Followed redirects would turn the upload into a GET; the right address is the better fix.
            return ImgcompressError(
                f"{base} redirects to {response.headers.get('Location')}. "
                f"Set {URL_ENV} to the address it redirects to, for example https:// instead of http://."
            )
        if response.status_code in _GATEWAY_STATUSES:
            return UnreachableError(
                f"{base} answered {status}: imgcompress behind it does not answer. Check that the container is running."
            )
        message = _api_message(response)
        if message is None:
            # Not the API's own error shape: some other server, or imgcompress older than 1.1.0.
            return ImgcompressError(
                f"{base} answered {status}. Check that {URL_ENV} is the address of imgcompress 1.1.0 or newer."
            )
        text = f"imgcompress answered {response.status_code}: {message}"
        if response.status_code == 401:
            text += f" Set {API_KEY_ENV} to the PUBLIC_API_KEY of the container."
        return ImgcompressError(text)


def _job_path(job: Job) -> str:
    return f"/jobs/{quote(job.id, safe='')}"


def _job_headers(job: Job) -> dict[str, str]:
    return {JOB_TOKEN_HEADER: job.token}


def _api_message(response: httpx2.Response) -> str | None:
    """The ``message`` of the API's error body ({"error": ..., "message": ...}), else None."""
    try:
        body = response.json()
    except ValueError:
        return None
    message = body.get("message") if isinstance(body, dict) else None
    return message.strip() if isinstance(message, str) and message.strip() else None
