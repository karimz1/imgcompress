"""The tools against a running imgcompress container, used the way an MCP client uses them.

Opt-in: set IMGCOMPRESS_E2E_URL to the container's address, and IMGCOMPRESS_E2E_API_KEY to its
PUBLIC_API_KEY if it has one. The CI job `test-mcp-server` starts a container with
ENABLE_PUBLIC_API=true and a key, so the OpenAPI document is served and the key is checked.
"""

import os
import struct
import sys
from pathlib import Path

import httpx2
import pytest
from mcp import Client, StdioServerParameters

from imgcompress_mcp.api import Settings
from imgcompress_mcp.server import create_server

E2E_URL = (os.environ.get("IMGCOMPRESS_E2E_URL") or "").strip()
E2E_API_KEY = (os.environ.get("IMGCOMPRESS_E2E_API_KEY") or "").strip() or None
SAMPLES = Path(__file__).resolve().parents[2] / "tests" / "sample-images"

pytestmark = [
    pytest.mark.skipif(not E2E_URL, reason="IMGCOMPRESS_E2E_URL is not set; these tests need a running container."),
    pytest.mark.anyio,
]

# Form fields that are not options of the tool: the uploads, and the folders the web UI sends for dropped folders.
FORM_ONLY = {"files[]", "relative_dirs[]"}
# Tool parameters that stay on this computer.
TOOL_ONLY = {"files", "output_dir"}


def stdio_server(api_key: str | None = E2E_API_KEY) -> StdioServerParameters:
    """This package started as a subprocess, like Claude Desktop or Claude Code start it."""
    env = {"IMGCOMPRESS_URL": E2E_URL}
    if api_key:
        env["IMGCOMPRESS_API_KEY"] = api_key
    return StdioServerParameters(command=sys.executable, args=["-m", "imgcompress_mcp"], env=env)


def text(result) -> str:
    return "\n".join(block.text for block in result.content)


def copy_sample(name: str, folder: Path) -> Path:
    target = folder / name
    target.write_bytes((SAMPLES / name).read_bytes())
    return target


def constraints(schema: dict) -> dict:
    """Type, choices and bounds of a field, also inside the anyOf of an optional tool parameter."""
    for branch in schema.get("anyOf", [schema]):
        if branch.get("type") != "null":
            return {
                key: sorted(value) if key == "enum" else value
                for key, value in branch.items()
                if key in ("type", "enum", "minimum", "maximum")
            }
    return {}


async def test_the_tool_options_match_the_api():
    response = httpx2.get(f"{Settings(url=E2E_URL).api_base}/openapi.json")
    if response.status_code == 404:
        pytest.skip("The container serves the OpenAPI document only with ENABLE_PUBLIC_API=true.")
    response.raise_for_status()
    media = response.json()["paths"]["/jobs"]["post"]["requestBody"]["content"]["multipart/form-data"]
    form = media["schema"]["properties"]
    async with Client(create_server(Settings(url=E2E_URL, api_key=E2E_API_KEY))) as client:
        tools = {tool.name: tool for tool in (await client.list_tools()).tools}
    params = tools["convert_images"].input_schema["properties"]

    assert set(params) - TOOL_ONLY == set(form) - FORM_ONLY
    for name in set(form) - FORM_ONLY:
        assert constraints(params[name]) == constraints(form[name]), name


async def test_converts_over_stdio_like_an_mcp_client(tmp_path):
    source = copy_sample("test_rembg_cli.jpg", tmp_path)
    async with Client(stdio_server()) as client:
        result = await client.call_tool("convert_images", {"files": [str(source)], "format": "png", "width": 64})

    assert not result.is_error, text(result)
    saved = Path(result.structured_content["saved_files"][0]["path"])
    assert saved == tmp_path / "test_rembg_cli.png"
    data = saved.read_bytes()
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    width, height = struct.unpack(">II", data[16:24])
    assert (width, height) == (64, 64)
    assert result.structured_content["output_bytes"] == len(data)


async def test_converts_a_folder_into_an_output_folder(tmp_path):
    copy_sample("test_rembg_cli.jpg", tmp_path)
    copy_sample("svg-import.svg", tmp_path)
    out = tmp_path / "webp"
    async with Client(create_server(Settings(url=E2E_URL, api_key=E2E_API_KEY))) as client:
        result = await client.call_tool(
            "convert_images", {"files": [str(tmp_path)], "format": "webp", "quality": 70, "output_dir": str(out)}
        )

    assert not result.is_error, text(result)
    assert sorted(path.name for path in out.iterdir()) == ["svg-import.webp", "test_rembg_cli.webp"]
    for path in out.iterdir():
        data = path.read_bytes()
        assert data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    assert result.structured_content["failed"] == []


async def test_fits_to_an_exact_size(tmp_path):
    photo = copy_sample("test_rembg_cli.jpg", tmp_path)
    async with Client(create_server(Settings(url=E2E_URL, api_key=E2E_API_KEY))) as client:
        result = await client.call_tool(
            "convert_images",
            {"files": [str(photo)], "format": "png", "fit_width": 120, "fit_height": 40, "fit_mode": "transparent"},
        )

    assert not result.is_error, text(result)
    data = Path(result.structured_content["saved_files"][0]["path"]).read_bytes()
    assert struct.unpack(">II", data[16:24]) == (120, 40)


async def test_a_wrong_key_says_what_to_set(tmp_path):
    info = httpx2.get(f"{Settings(url=E2E_URL).api_base}/info", headers=_auth()).json()
    if not info["auth_required"]:
        pytest.skip("The container has no PUBLIC_API_KEY.")
    photo = copy_sample("test_rembg_cli.jpg", tmp_path)
    async with Client(stdio_server(api_key="not-the-key")) as client:
        result = await client.call_tool("convert_images", {"files": [str(photo)], "format": "png"})

    assert result.is_error
    assert "imgcompress answered 401" in text(result)
    assert "Set IMGCOMPRESS_API_KEY" in text(result)
    assert sorted(path.name for path in tmp_path.iterdir()) == ["test_rembg_cli.jpg"]


async def test_server_info_and_formats():
    async with Client(create_server(Settings(url=E2E_URL, api_key=E2E_API_KEY))) as client:
        info = await client.call_tool("server_info", {})
        formats = await client.call_tool("list_formats", {})

    assert not info.is_error and not formats.is_error
    assert '"api_version": "1"' in text(info)
    assert '".heic"' in text(formats) and '"webp"' in text(formats)


def _auth() -> dict[str, str]:
    return {"Authorization": f"Bearer {E2E_API_KEY}"} if E2E_API_KEY else {}
