"""Remove a source-pixel rectangle with Carve's 512px LaMa FP32 export."""

import os
from functools import lru_cache
from io import BytesIO
from pathlib import Path
from threading import Lock

import numpy as np
from PIL import Image, ImageOps

_lock = Lock()
_SIZE = 512


class ModelUnavailable(RuntimeError):
    pass


@lru_cache(maxsize=1)
def _session():
    home = Path(os.environ.get("IMGCOMPRESS_MODEL_HOME", ".models"))
    path = Path(os.environ.get("LAMA_MODEL_PATH", home / "lama_fp32.onnx"))
    if not path.is_file():
        raise ModelUnavailable("AI Remove needs lama_fp32.onnx. Set LAMA_MODEL_PATH on the server.")
    import onnxruntime as ort

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = min(8, os.cpu_count() or 1)
    return ort.InferenceSession(str(path), sess_options=opts, providers=["CPUExecutionProvider"])


def _fill(image, rect, session):
    x, y, w, h = rect
    # Keep nearby texture and avoid shrinking the entire 4K frame to 512.
    side = max(96, int(max(w, h) * 1.6))
    width, height = image.size
    cw, ch = min(width, side), min(height, side)
    left = min(max(0, x - (cw - w) // 2), width - cw)
    top = min(max(0, y - (ch - h) // 2), height - ch)
    scale = _SIZE / max(cw, ch)
    rw, rh = max(1, round(cw * scale)), max(1, round(ch * scale))
    tile = image.crop((left, top, left + cw, top + ch)).convert("RGB")
    pixels = np.asarray(tile.resize((rw, rh), Image.Resampling.LANCZOS), dtype=np.float32)
    pixels = np.pad(pixels, ((0, _SIZE - rh), (0, _SIZE - rw), (0, 0)), mode="edge")
    x0, y0 = (x - left) * rw // cw, (y - top) * rh // ch
    x1 = ((x + w - left) * rw + cw - 1) // cw
    y1 = ((y + h - top) * rh + ch - 1) // ch
    mask = np.zeros((1, 1, _SIZE, _SIZE), dtype=np.float32)
    mask[:, :, y0:y1, x0:x1] = 1
    inputs = {"image": pixels.transpose(2, 0, 1)[None] / 255, "mask": mask}
    result = session.run(None, inputs)[0][0, :, :rh, :rw].transpose(1, 2, 0)
    restored = Image.fromarray(np.clip(result, 0, 255).astype(np.uint8))
    # Sample only the selected area. Never re-encode neighbouring pixels via the model.
    box = ((x-left)*rw/cw, (y-top)*rh/ch, (x+w-left)*rw/cw, (y+h-top)*rh/ch)
    patch = restored.resize((w, h), Image.Resampling.BICUBIC, box=box)
    if image.mode == "RGBA":
        patch.putalpha(image.crop((x, y, x + w, y + h)).getchannel("A"))
    image.paste(patch, (x, y))


def remove(stream, rect, max_mp):
    with _lock, Image.open(stream, formats=("JPEG", "PNG", "WEBP")) as source:
        if source.width * source.height > min(max_mp, 32) * 1_000_000:
            raise OverflowError("Image exceeds the AI Remove pixel limit.")
        if getattr(source, "is_animated", False):
            raise ValueError("Select a still image.")
        image = ImageOps.exif_transpose(source)
        x, y, w, h = rect
        if min(x, y) < 0 or min(w, h) < 1 or x+w > image.width or y+h > image.height:
            raise ValueError("Select an area within the image.")
        if w == image.width and h == image.height:
            raise ValueError("Leave some surrounding pixels for AI Remove.")
        alpha = "A" in image.getbands() or "transparency" in image.info
        image = image.convert("RGBA" if alpha else "RGB")
        image.info.clear()
        _fill(image, rect, _session())
        out = BytesIO()
        image.save(out, "PNG")
        out.seek(0)
        return out
