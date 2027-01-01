"""Install the optional LaMa weights without contacting any service at edit time."""

import hashlib
import shutil
import tempfile
import urllib.request
from pathlib import Path

URL = "https://huggingface.co/Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx"
SHA256 = "1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6"


def install():
    target = Path(__file__).resolve().parents[1] / ".models" / "lama_fp32.onnx"
    target.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent) as temp:
        path = Path(temp) / target.name
        with urllib.request.urlopen(URL, timeout=90) as response, path.open("wb") as file:
            shutil.copyfileobj(response, file)
        with path.open("rb") as file:
            if hashlib.file_digest(file, "sha256").hexdigest() != SHA256:
                raise RuntimeError("Unexpected LaMa model checksum. Download discarded.")
        path.replace(target)
    print(target)


if __name__ == "__main__":
    install()
