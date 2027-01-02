import io

import httpx2
import pytest
from fake_api import JOB_ID, JOB_TOKEN

from imgcompress_mcp.api import DEFAULT_URL, ImgcompressApi, ImgcompressError, Job, Settings, UnreachableError

JOB = Job(id=JOB_ID, token=JOB_TOKEN)


@pytest.mark.parametrize("url", [
    "http://nas:3001", "http://nas:3001/", "http://nas:3001/api/v1", "http://nas:3001/api/v1/",
])
def test_api_base_takes_the_app_address_with_or_without_api_v1(url):
    assert Settings(url=url).api_base == "http://nas:3001/api/v1"


def test_api_base_adds_http_to_a_bare_host():
    assert Settings(url="nas.lan:3001").api_base == "http://nas.lan:3001/api/v1"


def test_api_base_keeps_a_sub_path_behind_a_proxy():
    assert Settings(url="https://example.com/imgcompress").api_base == "https://example.com/imgcompress/api/v1"


def test_settings_from_env():
    assert Settings.from_env({}) == Settings(url=DEFAULT_URL, api_key=None)
    assert Settings.from_env({"IMGCOMPRESS_URL": "  ", "IMGCOMPRESS_API_KEY": ""}) == Settings(DEFAULT_URL, None)
    assert Settings.from_env(
        {"IMGCOMPRESS_URL": " http://nas:8080 ", "IMGCOMPRESS_API_KEY": " secret "}
    ) == Settings(url="http://nas:8080", api_key="secret")


@pytest.mark.anyio
async def test_sends_the_api_key_as_a_bearer_token(fake):
    fake.api_key = "secret"
    async with ImgcompressApi(Settings(url="http://imgcompress.test", api_key="secret"), fake.transport) as api:
        await api.info()
    assert fake.requests[0].headers["Authorization"] == "Bearer secret"


@pytest.mark.anyio
async def test_sends_no_authorization_header_without_a_key(fake, settings):
    async with ImgcompressApi(settings, fake.transport) as api:
        await api.info()
    assert "Authorization" not in fake.requests[0].headers


@pytest.mark.anyio
async def test_a_refused_key_says_which_setting_to_change(fake):
    fake.api_key = "right"
    async with ImgcompressApi(Settings(url="http://imgcompress.test", api_key="wrong"), fake.transport) as api:
        with pytest.raises(ImgcompressError) as caught:
            await api.info()
    message = str(caught.value)
    assert message.startswith("imgcompress answered 401: Send the API key")
    assert "Set IMGCOMPRESS_API_KEY to the PUBLIC_API_KEY of the container." in message
    assert "wrong" not in message and "right" not in message


@pytest.mark.anyio
async def test_api_errors_carry_the_message_of_the_api(fake, settings):
    fake.overrides[("GET", "/api/v1/info")] = httpx2.Response(
        500, json={"error": "Internal Server Error", "message": "Forced cleanup failed."}
    )
    async with ImgcompressApi(settings, fake.transport) as api:
        with pytest.raises(ImgcompressError, match=r"^imgcompress answered 500: Forced cleanup failed\.$"):
            await api.info()


@pytest.mark.anyio
@pytest.mark.parametrize("response", [
    httpx2.Response(404, text="<html>Not found</html>"),
    httpx2.Response(404, json={"detail": "Not Found"}),
])
async def test_an_answer_from_something_else_points_at_the_url(fake, settings, response):
    fake.overrides[("GET", "/api/v1/info")] = response
    async with ImgcompressApi(settings, fake.transport) as api:
        with pytest.raises(ImgcompressError) as caught:
            await api.info()
    assert str(caught.value) == (
        "http://imgcompress.test/api/v1 answered 404 Not Found. "
        "Check that IMGCOMPRESS_URL is the address of imgcompress 1.1.0 or newer."
    )


@pytest.mark.anyio
async def test_a_page_instead_of_json_points_at_the_url(fake, settings):
    fake.overrides[("GET", "/api/v1/formats")] = httpx2.Response(200, text="<html>Some other app</html>")
    async with ImgcompressApi(settings, fake.transport) as api:
        with pytest.raises(ImgcompressError, match="did not answer with JSON. Check that IMGCOMPRESS_URL"):
            await api.formats()


@pytest.mark.anyio
async def test_a_redirect_names_the_address_to_use(fake, settings):
    fake.overrides[("GET", "/api/v1/info")] = httpx2.Response(
        308, headers={"Location": "https://imgcompress.test/api/v1/info"}
    )
    async with ImgcompressApi(settings, fake.transport) as api:
        with pytest.raises(ImgcompressError) as caught:
            await api.info()
    assert str(caught.value) == (
        "http://imgcompress.test/api/v1 redirects to https://imgcompress.test/api/v1/info. "
        "Set IMGCOMPRESS_URL to the address it redirects to, for example https:// instead of http://."
    )


@pytest.mark.anyio
@pytest.mark.parametrize("status", [502, 503, 504])
async def test_a_proxy_without_imgcompress_behind_it_is_unreachable(fake, settings, status):
    fake.overrides[("GET", "/api/v1/info")] = httpx2.Response(status, text="<html>Bad Gateway</html>")
    async with ImgcompressApi(settings, fake.transport) as api:
        with pytest.raises(UnreachableError, match=rf"answered {status} .*Check that the container is running\.$"):
            await api.info()


@pytest.mark.anyio
async def test_no_answer_at_all_is_unreachable(settings):
    def refuse(request):
        raise httpx2.ConnectError("Connection refused", request=request)

    async with ImgcompressApi(settings, httpx2.MockTransport(refuse)) as api:
        with pytest.raises(UnreachableError) as caught:
            await api.info()
    assert str(caught.value) == (
        "Cannot reach imgcompress at http://imgcompress.test/api/v1 (Connection refused). "
        "Check that the container is running and that IMGCOMPRESS_URL is its address."
    )


@pytest.mark.anyio
async def test_the_job_token_travels_only_in_the_header(fake, settings, photo):
    async with ImgcompressApi(settings, fake.transport) as api:
        job, started = await api.start_job([photo], {"format": "webp"})
        await api.job_status(job)
        await api.download(job, "photo.webp", io.BytesIO())
        await api.cancel_job(job)
    assert job == JOB and started["status"] == "queued"
    job_requests = fake.requests[1:]
    assert [f"{r.method} {r.url.path}" for r in job_requests] == [
        f"GET /api/v1/jobs/{JOB_ID}",
        f"GET /api/v1/jobs/{JOB_ID}/files/photo.webp",
        f"POST /api/v1/jobs/{JOB_ID}/cancel",
    ]
    for request in fake.requests:
        assert JOB_TOKEN not in str(request.url)
    assert all(request.headers["X-Job-Token"] == JOB_TOKEN for request in job_requests)


@pytest.mark.anyio
async def test_start_job_uploads_the_files_and_the_fields(fake, settings, tmp_path):
    first, second = tmp_path / "a.png", tmp_path / "b.heic"
    first.write_bytes(b"first")
    second.write_bytes(b"second")
    async with ImgcompressApi(settings, fake.transport) as api:
        await api.start_job([first, second], {"format": "png", "width": "800"})
        await api.info()
    upload = fake.uploads[0]
    assert upload.files == [("a.png", b"first"), ("b.heic", b"second")]
    assert upload.fields == {"format": "png", "width": "800"}
    # The container answers POST /jobs only after storing every upload.
    assert fake.requests[0].extensions["timeout"]["read"] == 600.0
    assert fake.requests[1].extensions["timeout"]["read"] == 120.0


@pytest.mark.anyio
async def test_download_streams_the_file_and_encodes_each_path_segment(fake, settings):
    fake.results = {"holiday/day 1/photo #1.webp": b"0123456789"}
    target = io.BytesIO()
    async with ImgcompressApi(settings, fake.transport) as api:
        size = await api.download(JOB, "holiday/day 1/photo #1.webp", target)
    assert size == 10 and target.getvalue() == b"0123456789"
    assert fake.requests[0].url.raw_path == f"/api/v1/jobs/{JOB_ID}/files/holiday/day%201/photo%20%231.webp".encode()


@pytest.mark.anyio
async def test_a_failed_download_raises_the_api_message(fake, settings):
    target = io.BytesIO()
    async with ImgcompressApi(settings, fake.transport) as api:
        with pytest.raises(ImgcompressError, match="answered 404: Job not found"):
            await api.download(JOB, "missing.webp", target)
    assert target.getvalue() == b""


@pytest.mark.anyio
async def test_a_redirected_download_writes_nothing(fake, settings):
    fake.overrides[("GET", f"/api/v1/jobs/{JOB_ID}/files/photo.webp")] = httpx2.Response(
        302, headers={"Location": "https://imgcompress.test/login"}, content=b"<html>Login</html>"
    )
    target = io.BytesIO()
    async with ImgcompressApi(settings, fake.transport) as api:
        with pytest.raises(ImgcompressError, match="redirects to https://imgcompress.test/login"):
            await api.download(JOB, "photo.webp", target)
    assert target.getvalue() == b""


@pytest.mark.anyio
async def test_cancel_is_fine_when_the_job_already_finished(fake, settings):
    fake.overrides[("POST", f"/api/v1/jobs/{JOB_ID}/cancel")] = httpx2.Response(
        409, json={"error": "Conflict", "message": "Job already finished."}
    )
    async with ImgcompressApi(settings, fake.transport) as api:
        await api.cancel_job(JOB)
