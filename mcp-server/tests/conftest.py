from __future__ import annotations

import pytest
from fake_api import FakeImgcompress

from imgcompress_mcp.api import Settings


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture
def fake() -> FakeImgcompress:
    return FakeImgcompress()


@pytest.fixture
def settings() -> Settings:
    return Settings(url="http://imgcompress.test")


@pytest.fixture
def photo(tmp_path):
    path = tmp_path / "photo.png"
    path.write_bytes(b"png-bytes")
    return path
