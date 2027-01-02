"""A fake /api/v1 in memory, so the tests need no container and no network."""

from __future__ import annotations

import email
from dataclasses import dataclass, field
from email.message import Message
from typing import Any
from urllib.parse import unquote

import httpx2

JOB_ID = "AAAAAAAAAAAAAAAAAAAAAA"
JOB_TOKEN = "job-token-" + "x" * 33


@dataclass
class Upload:
    fields: dict[str, str]
    files: list[tuple[str, bytes]]


@dataclass
class FakeImgcompress:
    """Answers like a running container. Change the attributes to script a test."""

    supported_formats: list[str] = field(default_factory=lambda: [".heic", ".jpg", ".png", ".svg"])
    # States returned by GET /jobs/<id>, one per poll; the last one repeats.
    polls: list[dict[str, Any]] = field(default_factory=list)
    # Results of the job by name, as GET /jobs/<id>/files/<name> serves them.
    results: dict[str, bytes] = field(default_factory=lambda: {"photo.webp": b"RIFF-webp-bytes"})
    errors: list[str] = field(default_factory=list)
    # (method, path) -> response, to make one route fail.
    overrides: dict[tuple[str, str], httpx2.Response] = field(default_factory=dict)
    api_key: str | None = None

    requests: list[httpx2.Request] = field(default_factory=list)
    uploads: list[Upload] = field(default_factory=list)
    canceled: bool = False

    @property
    def transport(self) -> httpx2.MockTransport:
        return httpx2.MockTransport(self.handle)

    def paths(self) -> list[str]:
        return [f"{request.method} {request.url.path}" for request in self.requests]

    def done_state(self, duration: float = 1.5) -> dict[str, Any]:
        return {
            "id": JOB_ID,
            "status": "done",
            "progress": {"files_done": 1, "files_total": 1},
            "result": {
                "converted_files": list(self.results),
                "process_summary": {"processed_files": list(self.results), "errors": list(self.errors)},
            },
            "duration_seconds": duration,
        }

    def handle(self, request: httpx2.Request) -> httpx2.Response:
        self.requests.append(request)
        path = request.url.path
        override = self.overrides.get((request.method, path))
        if override is not None:
            return override
        if self.api_key is not None and request.headers.get("Authorization") != f"Bearer {self.api_key}":
            return _error(401, "Send the API key as 'Authorization: Bearer <key>' or 'X-API-Key: <key>'.")
        if path == "/api/v1/formats":
            return httpx2.Response(200, json={
                "supported_formats": self.supported_formats,
                "verified_formats": [".png"],
                "preview_unsupported_formats": [".pdf"],
                "output_formats": ["jpeg", "png", "ico", "avif", "webp", "pdf"],
            })
        if path == "/api/v1/info":
            return httpx2.Response(200, json={
                "api_version": "1", "app_version": "1.1.0", "auth_required": self.api_key is not None,
                "limits": {"max_upload_size_mb": 40960, "max_output_megapixels": 144},
            })
        if path == "/api/v1/models/upscale":
            return httpx2.Response(200, json={"models": [{"id": "general", "available": True}]})
        if request.method == "POST" and path == "/api/v1/jobs":
            self.uploads.append(_parse_upload(request))
            return httpx2.Response(202, json={
                "id": JOB_ID, "token": JOB_TOKEN, "status": "queued",
                "progress": {"files_done": 0, "files_total": len(self.uploads[-1].files)},
            })
        job_prefix = f"/api/v1/jobs/{JOB_ID}"
        if path.startswith(job_prefix):
            if request.headers.get("X-Job-Token") != JOB_TOKEN:
                return _error(404, "Job not found. It may have expired, or the X-Job-Token is wrong.")
            rest = path[len(job_prefix):]
            if request.method == "GET" and rest == "":
                return httpx2.Response(200, json=self._next_state())
            if request.method == "POST" and rest == "/cancel":
                self.canceled = True
                return httpx2.Response(204)
            if request.method == "GET" and rest.startswith("/files/"):
                name = unquote(rest[len("/files/"):])
                if name in self.results:
                    return httpx2.Response(200, content=self.results[name])
                return _error(404, "Job not found. It may have expired, or the X-Job-Token is wrong.")
        return _error(404, "Not found.")

    def _next_state(self) -> dict[str, Any]:
        if not self.polls:
            return self.done_state()
        return self.polls.pop(0) if len(self.polls) > 1 else self.polls[0]


def _error(status: int, message: str) -> httpx2.Response:
    return httpx2.Response(status, json={"error": "Error", "message": message})


def _parse_upload(request: httpx2.Request) -> Upload:
    body = request.read()
    head = f"Content-Type: {request.headers['Content-Type']}\r\n\r\n".encode()
    message: Message = email.message_from_bytes(head + body)
    fields: dict[str, str] = {}
    files: list[tuple[str, bytes]] = []
    for part in message.get_payload():
        name = part.get_param("name", header="content-disposition")
        payload = part.get_payload(decode=True)
        if part.get_filename() is not None:
            assert name == "files[]"
            files.append((part.get_filename(), payload))
        else:
            fields[name] = payload.decode()
    return Upload(fields=fields, files=files)


def state(status: str, **progress: Any) -> dict[str, Any]:
    return {"id": JOB_ID, "status": status, "progress": progress}
