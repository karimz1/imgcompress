import os
import time

import anyio
import httpx2
import pytest
from fake_api import JOB_ID, state

from imgcompress_mcp.api import ImgcompressApi, ImgcompressError, UnreachableError
from imgcompress_mcp import conversion
from imgcompress_mcp.conversion import ConversionResult, SavedFile, convert

pytestmark = pytest.mark.anyio


async def run(settings, transport, files, output_dir=None, fields=None, on_progress=None) -> ConversionResult:
    async with ImgcompressApi(settings, transport) as api:
        return await convert(
            api, files, output_dir, fields or {"format": "webp"}, on_progress=on_progress, poll_interval=0
        )


async def test_uploads_then_saves_the_results_next_to_the_first_file(fake, settings, photo):
    result = await run(settings, fake.transport, [str(photo)], fields={"format": "webp", "quality": "80"})

    saved = photo.parent / "photo.webp"
    assert saved.read_bytes() == b"RIFF-webp-bytes"
    assert result == ConversionResult(
        saved_files=[SavedFile(path=str(saved), size_bytes=15)],
        failed=[],
        input_bytes=9,
        output_bytes=15,
        duration_seconds=1.5,
    )
    assert fake.uploads[0].fields == {"format": "webp", "quality": "80"}
    assert fake.uploads[0].files == [("photo.png", b"png-bytes")]
    assert fake.paths() == [
        "GET /api/v1/formats",
        "POST /api/v1/jobs",
        f"GET /api/v1/jobs/{JOB_ID}",
        f"GET /api/v1/jobs/{JOB_ID}/files/photo.webp",
    ]


async def test_creates_the_output_folder(fake, settings, photo, tmp_path):
    out = tmp_path / "web" / "small"
    result = await run(settings, fake.transport, [str(photo)], output_dir=str(out))
    assert (out / "photo.webp").read_bytes() == b"RIFF-webp-bytes"
    assert result.saved_files[0].path == str(out / "photo.webp")


async def test_expands_the_home_folder(fake, settings, photo, monkeypatch):
    monkeypatch.setenv("HOME", str(photo.parent))
    result = await run(settings, fake.transport, ["~/photo.png"], output_dir="~/out")
    assert result.saved_files[0].path == str(photo.parent / "out" / "photo.webp")


async def test_never_overwrites_a_file(fake, settings, photo):
    (photo.parent / "photo.webp").write_bytes(b"mine")
    (photo.parent / "photo_1.webp").write_bytes(b"mine too")
    result = await run(settings, fake.transport, [str(photo)])
    assert result.saved_files[0].path == str(photo.parent / "photo_2.webp")
    assert (photo.parent / "photo.webp").read_bytes() == b"mine"
    assert (photo.parent / "photo_1.webp").read_bytes() == b"mine too"


async def test_saves_every_result_and_lists_the_inputs_that_failed(fake, settings, photo):
    fake.results = {"photo.webp": b"one", "photo_1.webp": b"three"}
    fake.errors = ["broken.png: cannot identify image file"]
    result = await run(settings, fake.transport, [str(photo)])
    assert [item.path for item in result.saved_files] == [
        str(photo.parent / "photo.webp"), str(photo.parent / "photo_1.webp"),
    ]
    assert result.output_bytes == 8
    assert result.failed == ["broken.png: cannot identify image file"]


async def test_uploads_a_file_given_twice_once(fake, settings, photo):
    await run(settings, fake.transport, [str(photo), str(photo.parent / "." / "photo.png")])
    assert fake.uploads[0].files == [("photo.png", b"png-bytes")]


async def test_a_missing_path_stops_before_any_request(fake, settings, photo, tmp_path):
    with pytest.raises(ImgcompressError, match=r"^Not found: .*nope\.png, .*gone\. Give the full path"):
        await run(settings, fake.transport, [str(photo), str(tmp_path / "nope.png"), str(tmp_path / "gone")])
    assert fake.requests == []


async def test_a_folder_adds_the_images_directly_in_it(fake, settings, tmp_path):
    folder = tmp_path / "holiday"
    (folder / "day2").mkdir(parents=True)
    for name in ("b.HEIC", "a.jpg", ".hidden.jpg", "notes.txt", "day2/c.png"):
        (folder / name).write_bytes(name.encode())
    result = await run(settings, fake.transport, [str(folder), str(folder / "a.jpg")])
    assert fake.uploads[0].files == [("a.jpg", b"a.jpg"), ("b.HEIC", b"b.HEIC")]
    assert result.saved_files[0].path == str(folder / "photo.webp")
    assert result.input_bytes == 11


async def test_a_folder_without_images_is_an_error(fake, settings, photo, tmp_path):
    empty = tmp_path / "empty"
    empty.mkdir()
    (empty / "notes.txt").write_text("text")
    with pytest.raises(ImgcompressError, match=r"^No supported images directly in: .*empty\.$"):
        await run(settings, fake.transport, [str(photo), str(empty)])
    assert fake.paths() == ["GET /api/v1/formats"]


async def test_an_output_folder_that_is_a_file_stops_before_any_request(fake, settings, photo):
    with pytest.raises(ImgcompressError, match="The output folder is a file"):
        await run(settings, fake.transport, [str(photo)], output_dir=str(photo))
    assert fake.requests == []


async def test_other_file_types_are_never_uploaded(fake, settings, photo, tmp_path):
    notes = tmp_path / "notes.txt"
    notes.write_text("private")
    with pytest.raises(ImgcompressError, match=r"^Not a supported image type: notes\.txt\. The list_formats tool"):
        await run(settings, fake.transport, [str(photo), str(notes)])
    assert fake.paths() == ["GET /api/v1/formats"]


async def test_the_type_check_ignores_case(fake, settings, tmp_path):
    shout = tmp_path / "PHOTO.PNG"
    shout.write_bytes(b"png")
    await run(settings, fake.transport, [str(shout)])
    assert fake.uploads[0].files == [("PHOTO.PNG", b"png")]


async def test_reports_progress_that_only_goes_up(fake, settings, photo):
    fake.results = {"a.png": b"a", "b.png": b"b"}
    fake.polls = [
        state("running", files_done=0, files_total=2),
        state("running", files_done=0, files_total=2, waiting=True),
        state("running", files_done=0, files_total=2, tiles_done=4, tiles_total=16),
        state("running", files_done=0, files_total=2, tiles_done=4, tiles_total=16),
        state("running", files_done=0, files_total=2, tiles_done=16, tiles_total=16),
        state("running", files_done=1, files_total=2, tiles_done=0, tiles_total=0),
        state("running", files_done=1, files_total=2, tiles_done=8, tiles_total=16),
        {**fake.done_state(), "progress": {"files_done": 2, "files_total": 2}},
    ]
    seen = []

    async def on_progress(progress, total, message):
        seen.append((progress, total, message))

    second = photo.parent / "second.png"
    second.write_bytes(b"png")
    await run(settings, fake.transport, [str(photo), str(second)], on_progress=on_progress)
    assert seen == [
        (0.0, 2.0, "Queued"),
        (0.25, 2.0, "AI upscaling file 1 of 2: 25%"),
        (1.0, 2.0, "AI upscaling file 1 of 2: 100%"),
        (1.5, 2.0, "AI upscaling file 2 of 2: 50%"),
        (2.0, 2.0, "Converted, downloading the results"),
    ]


async def test_a_failed_job_raises_its_error_and_saves_nothing(fake, settings, photo):
    fake.polls = [{"id": JOB_ID, "status": "failed", "error": "Image processing failed: photo.png: broken"}]
    with pytest.raises(ImgcompressError, match=r"^The conversion failed: Image processing failed: photo\.png"):
        await run(settings, fake.transport, [str(photo)])
    assert sorted(path.name for path in photo.parent.iterdir()) == ["photo.png"]


async def test_a_job_canceled_on_the_server_raises(fake, settings, photo):
    fake.polls = [state("canceled", files_done=0, files_total=1)]
    with pytest.raises(ImgcompressError, match="canceled on the server"):
        await run(settings, fake.transport, [str(photo)])


async def test_cancels_the_job_when_the_call_is_canceled(fake, settings, photo):
    fake.polls = [state("running", files_done=0, files_total=1)]
    with anyio.move_on_after(0.2):
        async with ImgcompressApi(settings, fake.transport) as api:
            await convert(api, [str(photo)], None, {"format": "webp"}, poll_interval=0.01)
    assert fake.canceled
    assert fake.paths()[-1] == f"POST /api/v1/jobs/{JOB_ID}/cancel"
    assert not (photo.parent / "photo.webp").exists()


def failing_polls(fake, failures: int) -> httpx2.MockTransport:
    """The fake, but the first ``failures`` polls get no answer: refused, then a proxy's 502, in turns."""
    left = [failures]

    def handle(request):
        if request.method == "GET" and request.url.path == f"/api/v1/jobs/{JOB_ID}" and left[0] > 0:
            left[0] -= 1
            if left[0] % 2:
                return httpx2.Response(502, text="Bad Gateway")
            raise httpx2.ConnectError("Connection refused", request=request)
        return fake.handle(request)

    return httpx2.MockTransport(handle)


async def test_polls_without_answer_are_retried(fake, settings, photo):
    result = await run(settings, failing_polls(fake, 20), [str(photo)])
    assert len(result.saved_files) == 1
    assert not fake.canceled


async def test_gives_up_and_cancels_when_polls_stay_unanswered(fake, settings, photo, monkeypatch):
    monkeypatch.setattr(conversion, "MAX_UNANSWERED_SECONDS", 0.05)
    with anyio.fail_after(5), pytest.raises(UnreachableError):
        await run(settings, failing_polls(fake, 10**6), [str(photo)])
    assert fake.canceled


async def test_an_answer_restarts_the_unanswered_clock(fake, settings, photo, monkeypatch):
    monkeypatch.setattr(conversion, "MAX_UNANSWERED_SECONDS", 0.05)
    running = state("running", files_done=0, files_total=1)
    fake.polls = [running, running, running, fake.done_state()]
    outages = iter([True, False, True, False, True, False])

    def handle(request):
        if request.method == "GET" and request.url.path == f"/api/v1/jobs/{JOB_ID}" and next(outages, False):
            # Each outage lasts 0.04 s: shorter than the limit, but 0.12 s in total.
            time.sleep(0.04)
            raise httpx2.ConnectError("Connection refused", request=request)
        return fake.handle(request)

    result = await run(settings, httpx2.MockTransport(handle), [str(photo)])
    assert len(result.saved_files) == 1
    assert not fake.canceled


async def test_an_api_error_while_polling_cancels_the_job_at_once(fake, settings, photo):
    fake.overrides[("GET", f"/api/v1/jobs/{JOB_ID}")] = httpx2.Response(
        404, json={"error": "Not Found", "message": "Job not found. It may have expired, or the X-Job-Token is wrong."}
    )
    with pytest.raises(ImgcompressError, match="answered 404: Job not found"):
        await run(settings, fake.transport, [str(photo)])
    assert fake.paths().count(f"GET /api/v1/jobs/{JOB_ID}") == 1
    assert fake.canceled


async def test_results_stay_in_the_output_folder(fake, settings, photo):
    fake.results = {"holiday/day1/photo.webp": b"nested"}
    result = await run(settings, fake.transport, [str(photo)])
    assert result.saved_files[0].path == str(photo.parent / "photo.webp")
    assert (photo.parent / "photo.webp").read_bytes() == b"nested"


async def test_a_result_without_a_usable_name_is_refused(fake, settings, photo):
    fake.results = {"..": b"x"}
    with pytest.raises(ImgcompressError, match="invalid name"):
        await run(settings, fake.transport, [str(photo)])


async def test_a_failed_download_leaves_no_partial_file(fake, settings, photo):
    fake.overrides[("GET", f"/api/v1/jobs/{JOB_ID}/files/photo.webp")] = httpx2.Response(
        404, json={"error": "Not Found", "message": "Job not found. It may have expired, or the X-Job-Token is wrong."}
    )
    with pytest.raises(ImgcompressError, match="Job not found"):
        await run(settings, fake.transport, [str(photo)])
    assert not (photo.parent / "photo.webp").exists()


needs_permissions = pytest.mark.skipif(os.geteuid() == 0, reason="root ignores file permissions")


@needs_permissions
async def test_an_output_folder_without_write_access_is_a_clear_error(fake, settings, photo, tmp_path):
    locked = tmp_path / "locked"
    locked.mkdir()
    locked.chmod(0o500)
    try:
        with pytest.raises(ImgcompressError, match=r"^Cannot save the results \(Permission denied: .*locked"):
            await run(settings, fake.transport, [str(photo)], output_dir=str(locked / "out"))
    finally:
        locked.chmod(0o700)


@needs_permissions
async def test_an_unreadable_input_is_a_clear_error(fake, settings, photo):
    photo.chmod(0o000)
    try:
        with pytest.raises(ImgcompressError, match=r"^Cannot read the input \(Permission denied: .*photo\.png\)\.$"):
            await run(settings, fake.transport, [str(photo)])
    finally:
        photo.chmod(0o600)
    assert fake.paths() == ["GET /api/v1/formats"]


async def test_a_failed_download_lists_the_results_saved_before_it(fake, settings, photo):
    fake.results = {"photo.webp": b"first", "photo_1.webp": b"second"}
    fake.overrides[("GET", f"/api/v1/jobs/{JOB_ID}/files/photo_1.webp")] = httpx2.Response(503, text="Unavailable")
    with pytest.raises(ImgcompressError) as caught:
        await run(settings, fake.transport, [str(photo)])
    saved = photo.parent / "photo.webp"
    assert str(caught.value).endswith(f"Check that the container is running. Saved before that: {saved}.")
    assert saved.read_bytes() == b"first"
    assert not (photo.parent / "photo_1.webp").exists()
