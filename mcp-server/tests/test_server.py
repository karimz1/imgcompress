import json

import pytest
from mcp import Client

from imgcompress_mcp.api import Settings
from imgcompress_mcp.server import create_server, form_fields

pytestmark = pytest.mark.anyio


def text(result) -> str:
    return "\n".join(block.text for block in result.content)


async def test_lists_the_three_tools(fake, settings):
    async with Client(create_server(settings, fake.transport)) as client:
        tools = {tool.name: tool for tool in (await client.list_tools()).tools}

    assert set(tools) == {"convert_images", "list_formats", "server_info"}
    convert = tools["convert_images"]
    assert convert.input_schema["required"] == ["files", "format"]
    assert convert.input_schema["properties"]["format"]["enum"] == ["jpeg", "png", "ico", "avif", "webp", "pdf"]
    assert convert.annotations.read_only_hint is False and convert.annotations.destructive_hint is False
    assert set(convert.output_schema["required"]) == {"saved_files", "input_bytes", "output_bytes"}
    assert tools["list_formats"].annotations.read_only_hint is True
    assert tools["server_info"].annotations.read_only_hint is True


async def test_convert_images_sends_the_options_and_reports_progress(fake, settings, photo):
    seen = []

    async def on_progress(progress, total, message):
        seen.append((progress, total, message))

    async with Client(create_server(settings, fake.transport, poll_interval=0)) as client:
        result = await client.call_tool(
            "convert_images",
            {
                "files": [str(photo)], "format": "webp", "quality": 80, "remove_background": True,
                "fit_width": 1080, "fit_height": 1080, "fit_mode": "blur", "fit_scale": 0.5,
            },
            progress_callback=on_progress,
        )

    assert not result.is_error, text(result)
    saved = str(photo.parent / "photo.webp")
    assert result.structured_content == {
        "saved_files": [{"path": saved, "size_bytes": 15}],
        "failed": [],
        "input_bytes": 9,
        "output_bytes": 15,
        "duration_seconds": 1.5,
    }
    assert json.loads(text(result))["saved_files"][0]["path"] == saved
    assert fake.uploads[0].fields == {
        "format": "webp", "quality": "80", "remove_background": "true",
        "fit_width": "1080", "fit_height": "1080", "fit_mode": "blur", "fit_scale": "0.5",
    }
    assert seen[0] == (0.0, 1.0, "Queued")
    assert seen[-1] == (1.0, 1.0, "Converted, downloading the results")


async def test_convert_images_without_a_progress_token(fake, settings, photo):
    async with Client(create_server(settings, fake.transport, poll_interval=0)) as client:
        result = await client.call_tool("convert_images", {"files": [str(photo)], "format": "png"})
    assert not result.is_error, text(result)
    assert fake.uploads[0].fields == {"format": "png"}


async def test_a_value_out_of_range_is_refused_before_any_request(fake, settings, photo):
    async with Client(create_server(settings, fake.transport)) as client:
        result = await client.call_tool("convert_images", {"files": [str(photo)], "format": "webp", "quality": 101})
        unknown = await client.call_tool("convert_images", {"files": [str(photo)], "format": "bmp"})
    assert result.is_error and "quality" in text(result)
    assert unknown.is_error and "format" in text(unknown)
    assert fake.requests == []


async def test_problems_come_back_as_tool_errors_the_model_can_read(fake, photo):
    fake.api_key = "right"
    server = create_server(Settings(url="http://imgcompress.test", api_key="wrong"), fake.transport)
    async with Client(server) as client:
        convert = await client.call_tool("convert_images", {"files": [str(photo)], "format": "webp"})
        formats = await client.call_tool("list_formats", {})
        info = await client.call_tool("server_info", {})
    for result in (convert, formats, info):
        assert result.is_error
        assert "imgcompress answered 401" in text(result)
        assert "Set IMGCOMPRESS_API_KEY to the PUBLIC_API_KEY of the container." in text(result)


async def test_list_formats(fake, settings):
    async with Client(create_server(settings, fake.transport)) as client:
        result = await client.call_tool("list_formats", {})
    assert json.loads(text(result)) == {
        "supported_formats": [".heic", ".jpg", ".png", ".svg"],
        "output_formats": ["jpeg", "png", "ico", "avif", "webp", "pdf"],
    }


async def test_server_info(fake, settings):
    async with Client(create_server(settings, fake.transport)) as client:
        result = await client.call_tool("server_info", {})
    info = json.loads(text(result))
    assert info["api_url"] == "http://imgcompress.test/api/v1"
    assert info["app_version"] == "1.1.0"
    assert info["limits"]["max_upload_size_mb"] == 40960
    assert info["upscale_models"] == [{"id": "general", "available": True}]


def test_form_fields_leave_unset_options_to_the_server():
    assert form_fields(
        format="png", quality=None, width=640, remove_background=False, webp_lossless=True, fit_x=0.25,
    ) == {"format": "png", "width": "640", "webp_lossless": "true", "fit_x": "0.25"}
