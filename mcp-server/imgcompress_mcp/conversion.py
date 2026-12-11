"""One conversion from local files to local results, through a background job.

1. Check the paths on this computer, then their types (GET /formats), before
   anything is uploaded. A folder stands for the images directly in it.
2. Upload them with the options (POST /jobs).
3. Poll the job (GET /jobs/<id>) and pass its progress on.
4. Download every result into the output folder (GET /jobs/<id>/files/<name>).
   Existing files are never overwritten: a number is added instead.

If the caller goes away (the MCP request is canceled) or polling fails, the job
is canceled on the server: nobody would collect its results, so it should not
keep the CPU busy.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping, Sequence
from pathlib import Path, PurePosixPath
from typing import Any, BinaryIO

import anyio
from pydantic import BaseModel, Field

from imgcompress_mcp.api import FINISHED_STATUSES, ImgcompressApi, ImgcompressError, Job, UnreachableError

ProgressCallback = Callable[[float, float | None, str], Awaitable[None]]

POLL_INTERVAL_SECONDS = 1.0
# How long polls may go unanswered (Wi-Fi gone, a proxy reloading) before the conversion is given up.
# The job keeps running on the server meanwhile, so a short outage must not throw a long upscale away.
MAX_UNANSWERED_SECONDS = 60.0
_CANCEL_TIMEOUT_SECONDS = 5.0


class SavedFile(BaseModel):
    path: str = Field(description="Where the result was saved on this computer.")
    size_bytes: int


class ConversionResult(BaseModel):
    saved_files: list[SavedFile] = Field(description="The results, in the order the server listed them.")
    failed: list[str] = Field(
        default_factory=list,
        description="One line per input that could not be converted. The other results are still saved.",
    )
    input_bytes: int = Field(description="Total size of the input files.")
    output_bytes: int = Field(description="Total size of the saved results.")
    duration_seconds: float | None = Field(default=None, description="Time the server spent on the conversion.")


async def convert(
    api: ImgcompressApi,
    files: Sequence[str],
    output_dir: str | None,
    fields: Mapping[str, str],
    on_progress: ProgressCallback | None = None,
    poll_interval: float = POLL_INTERVAL_SECONDS,
) -> ConversionResult:
    paths = _existing_paths(files)
    target_dir = _output_dir(output_dir, paths[0])
    supported = await _supported_types(api)
    try:
        sources = _image_files(paths, supported)
        input_bytes = sum(path.stat().st_size for path in sources)
        job, state = await api.start_job(sources, fields)
    except OSError as error:
        raise ImgcompressError(f"Cannot read the input ({_describe(error)}).") from error
    try:
        state = await _wait(api, job, state, on_progress, poll_interval)
    except BaseException:
        # Canceled by the client, or polling failed: nobody will collect the results.
        with anyio.move_on_after(_CANCEL_TIMEOUT_SECONDS, shield=True):
            try:
                await api.cancel_job(job)
            except ImgcompressError:
                pass
        raise

    status = state.get("status")
    if status == "failed":
        raise ImgcompressError(f"The conversion failed: {state.get('error') or 'no reason given'}")
    if status == "canceled":
        raise ImgcompressError("The conversion was canceled on the server.")

    result = state.get("result") or {}
    names = result.get("converted_files") or []
    failed = (result.get("process_summary") or {}).get("errors") or []
    saved: list[SavedFile] = []
    try:
        target_dir.mkdir(parents=True, exist_ok=True)
        for name in names:
            saved.append(await _download(api, job, name, target_dir))
    except (ImgcompressError, OSError) as error:
        reason = f"Cannot save the results ({_describe(error)})." if isinstance(error, OSError) else str(error)
        if saved:
            # So the model does not convert again just to get the ones it already has.
            reason += f" Saved before that: {', '.join(item.path for item in saved)}."
        raise ImgcompressError(reason) from error
    return ConversionResult(
        saved_files=saved,
        failed=list(failed),
        input_bytes=input_bytes,
        output_bytes=sum(item.size_bytes for item in saved),
        duration_seconds=state.get("duration_seconds"),
    )


def _existing_paths(files: Sequence[str]) -> list[Path]:
    """Absolute paths of existing files and folders, each once, in the given order."""
    paths: list[Path] = []
    missing: list[str] = []
    for raw in files:
        path = Path(raw).expanduser().resolve()
        if not (path.is_file() or path.is_dir()):
            missing.append(raw)
        elif path not in paths:
            paths.append(path)
    if missing:
        raise ImgcompressError(f"Not found: {', '.join(missing)}. Give the full path of each image or folder.")
    if not paths:
        raise ImgcompressError("Give at least one image or folder.")
    return paths


def _output_dir(output_dir: str | None, first_path: Path) -> Path:
    if output_dir:
        target = Path(output_dir).expanduser().resolve()
    else:
        target = first_path if first_path.is_dir() else first_path.parent
    if target.exists() and not target.is_dir():
        raise ImgcompressError(f"The output folder is a file: {target}")
    return target


async def _supported_types(api: ImgcompressApi) -> frozenset[str]:
    return frozenset(ext.lower() for ext in (await api.formats()).get("supported_formats") or [])


def _image_files(paths: Sequence[Path], supported: frozenset[str]) -> list[Path]:
    """The files to upload: only image types the server reads, so anything else stays on this computer.

    A file of another type is an error. A folder adds its supported images, sorted by name, and skips
    everything else (sub folders, hidden files such as .DS_Store, other types).
    """
    sources: list[Path] = []
    unsupported: list[str] = []
    empty: list[str] = []
    for path in paths:
        if path.is_dir():
            found = [
                child.resolve() for child in sorted(path.iterdir())
                if child.is_file() and not child.name.startswith(".") and child.suffix.lower() in supported
            ]
            if not found:
                empty.append(str(path))
        elif path.suffix.lower() in supported:
            found = [path]
        else:
            unsupported.append(path.name)
            continue
        sources.extend(item for item in found if item not in sources)
    if unsupported:
        raise ImgcompressError(
            f"Not a supported image type: {', '.join(unsupported)}. The list_formats tool lists the supported ones."
        )
    if empty:
        raise ImgcompressError(f"No supported images directly in: {', '.join(empty)}.")
    return sources


async def _wait(
    api: ImgcompressApi,
    job: Job,
    state: dict[str, Any],
    on_progress: ProgressCallback | None,
    poll_interval: float,
) -> dict[str, Any]:
    last_progress = -1.0
    unanswered_since: float | None = None
    while True:
        if on_progress is not None:
            progress, total, message = _progress(state)
            # MCP progress must go up with every notification.
            if progress > last_progress:
                last_progress = progress
                await on_progress(progress, total, message)
        if state.get("status") in FINISHED_STATUSES:
            return state
        await anyio.sleep(poll_interval)
        try:
            state = await api.job_status(job)
            unanswered_since = None
        except UnreachableError:
            now = anyio.current_time()
            if unanswered_since is None:
                unanswered_since = now
            if now - unanswered_since >= MAX_UNANSWERED_SECONDS:
                raise


def _progress(state: Mapping[str, Any]) -> tuple[float, float | None, str]:
    """(progress, total, message) counted in files: 2.5 of 4 means half of the third file is done."""
    progress = state.get("progress") or {}
    files_done = progress.get("files_done") or 0
    files_total = progress.get("files_total") or 0
    tiles_done = progress.get("tiles_done") or 0
    tiles_total = progress.get("tiles_total") or 0
    of_total = f" of {files_total}" if files_total else ""
    value = float(files_done)
    status = state.get("status")
    if status == "done":
        value = float(files_total or files_done)
        message = "Converted, downloading the results"
    elif status in FINISHED_STATUSES:
        message = f"Job {status}"
    elif status == "queued":
        message = "Queued"
    elif progress.get("waiting"):
        message = "Waiting for another AI upscale on the server to finish"
    elif tiles_total:
        share = min(tiles_done / tiles_total, 1.0)
        value += share
        message = f"AI upscaling file {files_done + 1}{of_total}: {round(100 * share)}%"
    else:
        message = f"{files_done}{of_total} files converted"
    total = float(files_total) if files_total else None
    return (min(value, total) if total else value), total, message


async def _download(api: ImgcompressApi, job: Job, name: str, target_dir: Path) -> SavedFile:
    # Only the base name is used, so a result can never land outside the output folder.
    base = PurePosixPath(name).name
    if base in ("", ".", ".."):
        raise ImgcompressError(f"The server listed a result with an invalid name: {name!r}")
    path, handle = _create_unique(target_dir / base)
    try:
        with handle:
            size = await api.download(job, name, handle)
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    return SavedFile(path=str(path), size_bytes=size)


def _describe(error: OSError) -> str:
    """"Permission denied: /path" instead of "[Errno 13] Permission denied: '/path'"."""
    reason = error.strerror or str(error)
    return f"{reason}: {error.filename}" if error.filename else reason


def _create_unique(path: Path) -> tuple[Path, BinaryIO]:
    """Creates ``path``, or ``stem_1.ext``, ``stem_2.ext``, ... if taken. Never overwrites a file."""
    candidate, number = path, 0
    while True:
        try:
            return candidate, candidate.open("xb")
        except FileExistsError:
            number += 1
            candidate = path.with_name(f"{path.stem}_{number}{path.suffix}")
