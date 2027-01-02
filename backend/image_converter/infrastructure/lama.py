"""Remove a source-pixel rectangle with Carve's 512px big-LaMa FP32 ONNX export."""

from dataclasses import dataclass
import gc
from io import BytesIO
import math
import os
from pathlib import Path
from threading import Lock, Timer

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageOps

_SIZE = 512
_REFINE_THRESHOLD = 560
_STRIP_MIN_LONG = 384
_STRIP_MAX_SHORT = 240
_MAX_REFINE_TILES_PER_AXIS = 4
_DEFAULT_IDLE_UNLOAD_SECONDS = 300

_session_lock = Lock()
_inference_lock = Lock()
_cached_session: tuple[str, object] | None = None
_unload_timer: Timer | None = None


@dataclass(frozen=True)
class PresetConfig:
    """Mask dilation, feathering, and high-res context settings for a removal preset."""

    dilate: int
    feather: int
    context_mult: float
    refine: bool = True
    tile_strips: bool = True


PRESETS: dict[str, PresetConfig] = {
    "logo": PresetConfig(dilate=10, feather=6, context_mult=3.0),
    "watermark": PresetConfig(dilate=8, feather=5, context_mult=3.0),
    "text": PresetConfig(dilate=6, feather=4, context_mult=2.8),
    "object": PresetConfig(dilate=12, feather=8, context_mult=3.0),
    "person": PresetConfig(dilate=16, feather=10, context_mult=3.2),
}
DEFAULT_PRESET = "object"


class ModelUnavailable(RuntimeError):
    pass


def _model_path() -> Path:
    home = Path(os.environ.get("IMGCOMPRESS_MODEL_HOME", ".models"))
    return Path(os.environ.get("LAMA_MODEL_PATH", home / "lama_fp32.onnx"))


def _cpu_thread_limit() -> int:
    """Pick a container-safe ONNX thread count respecting OMP_NUM_THREADS and cgroup quota."""
    env_threads = os.environ.get("OMP_NUM_THREADS", "").strip()
    if env_threads.isdigit() and int(env_threads) > 0:
        return min(8, int(env_threads))
    quota_cpus: int | None = None
    try:
        raw = Path("/sys/fs/cgroup/cpu.max").read_text(encoding="ascii").strip().split()
        if len(raw) == 2 and raw[0] != "max":
            quota, period = int(raw[0]), int(raw[1])
            if quota > 0 and period > 0:
                quota_cpus = max(1, math.ceil(quota / period))
    except OSError:
        pass
    host_cpus = os.cpu_count() or 1
    usable = min(host_cpus, quota_cpus) if quota_cpus else host_cpus
    return max(1, min(4, usable))


def _idle_unload_seconds() -> float:
    raw = os.environ.get("LAMA_IDLE_UNLOAD_SECONDS", str(_DEFAULT_IDLE_UNLOAD_SECONDS)).strip()
    try:
        return max(0.0, float(raw))
    except ValueError:
        return float(_DEFAULT_IDLE_UNLOAD_SECONDS)


def _schedule_idle_unload_locked() -> None:
    global _unload_timer
    if _unload_timer is not None:
        _unload_timer.cancel()
        _unload_timer = None
    delay = _idle_unload_seconds()
    if delay > 0:
        timer = Timer(delay, _unload_if_idle)
        timer.daemon = True
        timer.start()
        _unload_timer = timer


def _unload_if_idle() -> None:
    """Release the ONNX session after idle timeout when no inference is active."""
    global _cached_session, _unload_timer
    if not _inference_lock.acquire(blocking=False):
        with _session_lock:
            _schedule_idle_unload_locked()
        return
    try:
        with _session_lock:
            _cached_session = None
            _unload_timer = None
        gc.collect()
    finally:
        _inference_lock.release()


def _reset_session() -> None:
    """Clear the cached ONNX session (used by tests)."""
    global _cached_session, _unload_timer
    with _session_lock:
        if _unload_timer is not None:
            _unload_timer.cancel()
            _unload_timer = None
        _cached_session = None


def _session():
    global _cached_session
    path = _model_path()
    path_str = str(path)
    with _session_lock:
        if _cached_session is not None and _cached_session[0] == path_str:
            _schedule_idle_unload_locked()
            return _cached_session[1]
        if not path.is_file():
            raise ModelUnavailable(
                "AI Remove needs lama_fp32.onnx. Set LAMA_MODEL_PATH in the container."
            )
        import onnxruntime as ort

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = _cpu_thread_limit()
        opts.inter_op_num_threads = 1
        opts.enable_cpu_mem_arena = False
        opts.enable_mem_pattern = True
        session = ort.InferenceSession(
            path_str, sess_options=opts, providers=["CPUExecutionProvider"]
        )
        _cached_session = (path_str, session)
        _schedule_idle_unload_locked()
        return session


def resolve_preset(preset: str | None) -> tuple[str, PresetConfig]:
    name = (preset or DEFAULT_PRESET).strip().lower()
    if name not in PRESETS:
        allowed = ", ".join(PRESETS)
        raise ValueError(f"Unknown preset '{name}'. Choose one of: {allowed}.")
    return name, PRESETS[name]


def _dilated_box(
    rect: tuple[int, int, int, int], width: int, height: int, dilate: int
) -> tuple[int, int, int, int]:
    """Expand rect by dilate px while keeping at least 1px of surrounding context."""
    x, y, w, h = rect
    d = max(0, dilate)
    while d > 0:
        dx0 = max(0, x - d)
        dy0 = max(0, y - d)
        dx1 = min(width, x + w + d)
        dy1 = min(height, y + h + d)
        if not (dx0 == 0 and dy0 == 0 and dx1 == width and dy1 == height):
            return dx0, dy0, dx1, dy1
        d //= 2
    return x, y, x + w, y + h


def _crop_rgb(image: Image.Image, box: tuple[int, int, int, int]) -> Image.Image:
    tile = image.crop(box)
    return tile if tile.mode == "RGB" else tile.convert("RGB")


def _run_model(tile_rgb: Image.Image, mask_l: Image.Image, session) -> Image.Image:
    """Run big-LaMa at native scale (<=512) or LANCZOS downscale (>512) with reflect padding."""
    w, h = tile_rgb.size
    if max(w, h) > _SIZE:
        scale = _SIZE / max(w, h)
        rw, rh = max(1, round(w * scale)), max(1, round(h * scale))
        img_r = tile_rgb.resize((rw, rh), Image.Resampling.LANCZOS)
        msk_r = mask_l.resize((rw, rh), Image.Resampling.BILINEAR)
    else:
        rw, rh = w, h
        img_r = tile_rgb
        msk_r = mask_l

    arr = np.asarray(img_r, dtype=np.float32)
    m_arr = (np.asarray(msk_r, dtype=np.float32) >= 127.5).astype(np.float32)
    pad_b, pad_r = _SIZE - rh, _SIZE - rw
    if pad_b > 0 or pad_r > 0:
        pad_mode = "reflect" if min(rh, rw) > 1 else "edge"
        arr = np.pad(arr, ((0, pad_b), (0, pad_r), (0, 0)), mode=pad_mode)
        m_arr = np.pad(m_arr, ((0, pad_b), (0, pad_r)), mode="constant", constant_values=0.0)

    inputs = {
        "image": arr.transpose(2, 0, 1)[None] / 255.0,
        "mask": m_arr[None, None],
    }
    with _inference_lock:
        result = session.run(None, inputs)[0][0, :, :rh, :rw].transpose(1, 2, 0)
    restored = Image.fromarray(np.clip(result, 0, 255).astype(np.uint8))
    if (rw, rh) != (w, h):
        return restored.resize((w, h), Image.Resampling.LANCZOS)
    return restored


def _tile_positions(start: int, end: int, chunk: int, step: int) -> list[int]:
    if end - start <= chunk:
        return [start]
    positions = list(range(start, end - chunk + 1, step))
    if positions[-1] + chunk < end:
        positions.append(end - chunk)
    return positions


def _inpaint_strip(
    image: Image.Image, box: tuple[int, int, int, int], session
) -> Image.Image:
    """Inpaint a long, thin region at native 1:1 resolution using overlapping 512px tiles."""
    width, height = image.size
    dx0, dy0, dx1, dy1 = box
    dw, dh = dx1 - dx0, dy1 - dy0
    accum = np.zeros((dh, dw, 3), dtype=np.float32)
    weight = np.zeros((dh, dw, 1), dtype=np.float32)

    if dw >= dh:
        top = min(max(0, (dy0 + dy1) // 2 - _SIZE // 2), max(0, height - _SIZE))
        ch = min(_SIZE, height - top)
        starts = _tile_positions(
            max(0, dx0 - 96), min(width, dx1 + 96), min(_SIZE, width), 280
        )
        for left in starts:
            left = min(max(0, left), max(0, width - _SIZE))
            cw = min(_SIZE, width - left)
            mx0, my0 = max(0, dx0 - left), max(0, dy0 - top)
            mx1, my1 = min(cw, dx1 - left), min(ch, dy1 - top)
            if mx1 <= mx0 or my1 <= my0:
                continue
            tile = _crop_rgb(image, (left, top, left + cw, top + ch))
            tmask = Image.new("L", (cw, ch), 0)
            ImageDraw.Draw(tmask).rectangle((mx0, my0, mx1 - 1, my1 - 1), fill=255)
            pred = _run_model(tile, tmask, session)
            patch = np.asarray(pred.crop((mx0, my0, mx1, my1)), dtype=np.float32)
            ix0, iy0 = left + mx0, top + my0
            ix1, iy1 = left + mx1, top + my1
            wx = np.ones((iy1 - iy0, ix1 - ix0, 1), dtype=np.float32)
            ramp = min(64, (ix1 - ix0) // 3)
            if ramp > 1:
                if left > 0 and ix0 == left:
                    wx[:, :ramp, 0] *= np.linspace(0.05, 1.0, ramp)[None, :]
                if left + cw < width and ix1 == left + cw:
                    wx[:, -ramp:, 0] *= np.linspace(1.0, 0.05, ramp)[None, :]
            accum[iy0 - dy0 : iy1 - dy0, ix0 - dx0 : ix1 - dx0] += patch * wx
            weight[iy0 - dy0 : iy1 - dy0, ix0 - dx0 : ix1 - dx0] += wx
    else:
        left = min(max(0, (dx0 + dx1) // 2 - _SIZE // 2), max(0, width - _SIZE))
        cw = min(_SIZE, width - left)
        starts = _tile_positions(
            max(0, dy0 - 96), min(height, dy1 + 96), min(_SIZE, height), 280
        )
        for top in starts:
            top = min(max(0, top), max(0, height - _SIZE))
            ch = min(_SIZE, height - top)
            mx0, my0 = max(0, dx0 - left), max(0, dy0 - top)
            mx1, my1 = min(cw, dx1 - left), min(ch, dy1 - top)
            if mx1 <= mx0 or my1 <= my0:
                continue
            tile = _crop_rgb(image, (left, top, left + cw, top + ch))
            tmask = Image.new("L", (cw, ch), 0)
            ImageDraw.Draw(tmask).rectangle((mx0, my0, mx1 - 1, my1 - 1), fill=255)
            pred = _run_model(tile, tmask, session)
            patch = np.asarray(pred.crop((mx0, my0, mx1, my1)), dtype=np.float32)
            ix0, iy0 = left + mx0, top + my0
            ix1, iy1 = left + mx1, top + my1
            wy = np.ones((iy1 - iy0, ix1 - ix0, 1), dtype=np.float32)
            ramp = min(64, (iy1 - iy0) // 3)
            if ramp > 1:
                if top > 0 and iy0 == top:
                    wy[:ramp, :, 0] *= np.linspace(0.05, 1.0, ramp)[:, None]
                if top + ch < height and iy1 == top + ch:
                    wy[-ramp:, :, 0] *= np.linspace(1.0, 0.05, ramp)[:, None]
            accum[iy0 - dy0 : iy1 - dy0, ix0 - dx0 : ix1 - dx0] += patch * wy
            weight[iy0 - dy0 : iy1 - dy0, ix0 - dx0 : ix1 - dx0] += wy

    blended = (accum / np.maximum(weight, 1e-5)).clip(0, 255).astype(np.uint8)
    return Image.fromarray(blended)


def _refine_tiled(
    image: Image.Image,
    coarse_patch: Image.Image,
    box: tuple[int, int, int, int],
    session,
) -> Image.Image:
    """Refine a coarse large-area fill with overlapping native 512px windows using bounded RAM."""
    width, height = image.size
    dx0, dy0, dx1, dy1 = box
    dw, dh = dx1 - dx0, dy1 - dy0

    chunk_x = max(224, int(np.ceil(dw / _MAX_REFINE_TILES_PER_AXIS)) + 48)
    chunk_y = max(224, int(np.ceil(dh / _MAX_REFINE_TILES_PER_AXIS)) + 48)
    step_x = max(128, int(chunk_x * 0.72))
    step_y = max(128, int(chunk_y * 0.72))
    xs = _tile_positions(dx0, dx1, min(chunk_x, dw), step_x)
    ys = _tile_positions(dy0, dy1, min(chunk_y, dh), step_y)

    # Copy only the local neighborhood around the dilated box instead of duplicating a 24 MP image.
    max_win = max(_SIZE, int(round(max(chunk_x, chunk_y) * 2.0)))
    pad = max_win // 2 + 16
    wx0 = max(0, dx0 - pad)
    wy0 = max(0, dy0 - pad)
    wx1 = min(width, dx1 + pad)
    wy1 = min(height, dy1 + pad)
    work = _crop_rgb(image, (wx0, wy0, wx1, wy1))
    work.paste(coarse_patch, (dx0 - wx0, dy0 - wy0))
    work_w, work_h = work.size

    accum = np.zeros((dh, dw, 3), dtype=np.float32)
    weight = np.zeros((dh, dw, 1), dtype=np.float32)

    for ty in ys:
        for tx in xs:
            mx0, my0 = tx, ty
            mx1, my1 = min(dx1, tx + chunk_x), min(dy1, ty + chunk_y)
            win = max(_SIZE, int(round(max(mx1 - mx0, my1 - my0) * 2.0)))
            cw, ch = min(work_w, win), min(work_h, win)
            cx, cy = (mx0 + mx1) // 2 - wx0, (my0 + my1) // 2 - wy0
            left = min(max(0, cx - cw // 2), work_w - cw)
            top = min(max(0, cy - ch // 2), work_h - ch)
            tile = work.crop((left, top, left + cw, top + ch))
            tmask = Image.new("L", (cw, ch), 0)
            lmx0, lmy0 = mx0 - wx0 - left, my0 - wy0 - top
            lmx1, lmy1 = mx1 - wx0 - left, my1 - wy0 - top
            ImageDraw.Draw(tmask).rectangle((lmx0, lmy0, lmx1 - 1, lmy1 - 1), fill=255)
            pred = _run_model(tile, tmask, session)
            sub = np.asarray(pred.crop((lmx0, lmy0, lmx1, lmy1)), dtype=np.float32)
            sh, sw = sub.shape[:2]
            ramp = 32.0
            rx = np.minimum(np.arange(1, sw + 1), np.arange(sw, 0, -1)).astype(np.float32)
            ry = np.minimum(np.arange(1, sh + 1), np.arange(sh, 0, -1)).astype(np.float32)
            w2d = (
                np.minimum(rx / ramp, 1.0)[None, :] * np.minimum(ry / ramp, 1.0)[:, None]
            )[:, :, None]
            accum[my0 - dy0 : my1 - dy0, mx0 - dx0 : mx1 - dx0] += sub * w2d
            weight[my0 - dy0 : my1 - dy0, mx0 - dx0 : mx1 - dx0] += w2d

    refined = (accum / np.maximum(weight, 1e-5)).clip(0, 255).astype(np.uint8)
    return Image.fromarray(refined)


def _feathered_alpha(
    rect: tuple[int, int, int, int],
    box: tuple[int, int, int, int],
    feather: int,
) -> np.ndarray:
    """Build a [0, 1] matte: 1.0 inside rect, smooth feather in dilated band, 0 at outer rim."""
    x, y, w, h = rect
    dx0, dy0, dx1, dy1 = box
    dw, dh = dx1 - dx0, dy1 - dy0
    cx0, cy0 = x - dx0, y - dy0
    cx1, cy1 = x + w - dx0, y + h - dy0

    has_margin = dx0 < x or dy0 < y or dx1 > x + w or dy1 > y + h
    if feather <= 0 or not has_margin:
        return np.ones((dh, dw), dtype=np.float32)

    alpha = np.zeros((dh, dw), dtype=np.float32)
    alpha[cy0:cy1, cx0:cx1] = 1.0
    a_img = Image.fromarray((alpha * 255).astype(np.uint8), mode="L")
    a_img = a_img.filter(ImageFilter.GaussianBlur(radius=max(1.0, feather / 2.0)))
    a_arr = np.asarray(a_img, dtype=np.float32) / 255.0
    # Keep the core user selection 100% replaced so no ghosting of the removed object remains.
    a_arr[cy0:cy1, cx0:cx1] = 1.0
    if dx0 < x:
        a_arr[:, 0] = 0.0
    if dy0 < y:
        a_arr[0, :] = 0.0
    if dx1 > x + w:
        a_arr[:, -1] = 0.0
    if dy1 > y + h:
        a_arr[-1, :] = 0.0
    return a_arr


def _fill(image: Image.Image, rect: tuple[int, int, int, int], session, preset: str = DEFAULT_PRESET):
    _, cfg = resolve_preset(preset)
    width, height = image.size
    box = _dilated_box(rect, width, height, cfg.dilate)
    dx0, dy0, dx1, dy1 = box
    dw, dh = dx1 - dx0, dy1 - dy0

    is_strip = (dw > _STRIP_MIN_LONG and dh <= _STRIP_MAX_SHORT) or (
        dh > _STRIP_MIN_LONG and dw <= _STRIP_MAX_SHORT
    )

    if cfg.tile_strips and is_strip:
        patch_rgb = _inpaint_strip(image, box, session)
    else:
        # Never upscale small crops: use at least a native 512px context window.
        side = max(_SIZE, round(max(dw, dh) * cfg.context_mult))
        cw, ch = min(width, side), min(height, side)
        left = min(max(0, (dx0 + dx1 - cw) // 2), width - cw)
        top = min(max(0, (dy0 + dy1 - ch) // 2), height - ch)
        tile = _crop_rgb(image, (left, top, left + cw, top + ch))
        tmask = Image.new("L", (cw, ch), 0)
        ImageDraw.Draw(tmask).rectangle(
            (dx0 - left, dy0 - top, dx1 - left - 1, dy1 - top - 1), fill=255
        )
        coarse = _run_model(tile, tmask, session).crop(
            (dx0 - left, dy0 - top, dx1 - left, dy1 - top)
        )
        if cfg.refine and max(cw, ch) > _REFINE_THRESHOLD:
            patch_rgb = _refine_tiled(image, coarse, box, session)
        else:
            patch_rgb = coarse

    alpha = _feathered_alpha(rect, box, cfg.feather)
    orig_patch = np.asarray(_crop_rgb(image, box), dtype=np.float32)
    new_patch = np.asarray(patch_rgb, dtype=np.float32)
    blended = (
        new_patch * alpha[:, :, None] + orig_patch * (1.0 - alpha[:, :, None])
    ).clip(0, 255).astype(np.uint8)
    patch = Image.fromarray(blended, mode="RGB")
    if image.mode == "RGBA":
        patch = patch.convert("RGBA")
        patch.putalpha(image.crop(box).getchannel("A"))
    image.paste(patch, (dx0, dy0))


def remove(
    stream,
    rect: tuple[int, int, int, int],
    max_mp: int,
    preset: str = DEFAULT_PRESET,
) -> BytesIO:
    preset_name, _ = resolve_preset(preset)
    with Image.open(stream, formats=("JPEG", "PNG", "WEBP")) as source:
        if source.width * source.height > min(max_mp, 32) * 1_000_000:
            raise OverflowError("Image exceeds the AI Remove pixel limit.")
        if getattr(source, "is_animated", False):
            raise ValueError("Select a still image.")
        image = ImageOps.exif_transpose(source)
        x, y, w, h = rect
        if min(x, y) < 0 or min(w, h) < 1 or x + w > image.width or y + h > image.height:
            raise ValueError("Select an area within the image.")
        if w == image.width and h == image.height:
            raise ValueError("Leave some surrounding pixels for AI Remove.")
        alpha = "A" in image.getbands() or "transparency" in image.info
        image = image.convert("RGBA" if alpha else "RGB")
        image.info.clear()
        _fill(image, rect, _session(), preset=preset_name)
        out = BytesIO()
        image.save(out, "PNG")
        out.seek(0)
        return out
