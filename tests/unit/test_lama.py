from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
import os
from pathlib import Path
import unittest
from unittest.mock import MagicMock, patch

import numpy as np
from PIL import Image

from backend.image_converter.infrastructure import lama

_REPO_ROOT = Path(__file__).resolve().parents[2]
_PROJECT_LOGO = _REPO_ROOT / "images" / "logo_transparent.png"


def _picture(size=(160, 80), color=(10, 20, 30, 65), orientation=1, mode="RGBA"):
    stream = BytesIO()
    exif = Image.Exif()
    exif[274] = orientation
    img = Image.new(mode, size, color[: len(mode)])
    img.save(stream, "PNG", exif=exif)
    stream.seek(0)
    return stream


def _textured_image(width=640, height=480) -> Image.Image:
    """Deterministic multi-frequency textured background for regression tests."""
    yy, xx = np.mgrid[0:height, 0:width].astype(np.float32)
    r = 110 + 35 * np.sin(xx / 18.0) + 20 * np.cos(yy / 14.0)
    g = 120 + 30 * np.cos((xx + yy) / 22.0) + 15 * np.sin(xx / 7.0)
    b = 135 + 25 * np.sin((xx - yy) / 19.0) + 15 * np.cos(yy / 9.0)
    arr = np.stack([r, g, b], axis=-1).clip(0, 255).astype(np.uint8)
    return Image.fromarray(arr, mode="RGB")


def _ssim_rgb(a: np.ndarray, b: np.ndarray) -> float:
    c1 = (0.01 * 255.0) ** 2
    c2 = (0.03 * 255.0) ** 2
    a_f = a.astype(np.float64)
    b_f = b.astype(np.float64)
    vals = []
    for ch in range(3):
        x, y = a_f[:, :, ch], b_f[:, :, ch]
        mx, my = x.mean(), y.mean()
        vx, vy = x.var(), y.var()
        cov = ((x - mx) * (y - my)).mean()
        vals.append(((2 * mx * my + c1) * (2 * cov + c2)) / ((mx**2 + my**2 + c1) * (vx + vy + c2)))
    return float(np.mean(vals))


def _ncc(a: np.ndarray, b: np.ndarray) -> float:
    af = a.astype(np.float64).ravel()
    bf = b.astype(np.float64).ravel()
    af -= af.mean()
    bf -= bf.mean()
    denom = np.linalg.norm(af) * np.linalg.norm(bf)
    return 0.0 if denom == 0.0 else float(np.dot(af, bf) / denom)


class TestRemove(unittest.TestCase):
    @patch.object(lama, "_session")
    def test_mask_and_unmasked_pixels_byte_identical(self, session):
        session.return_value.run.return_value = [
            np.full((1, 3, 512, 512), 201, np.float32)
        ]
        src_img = _textured_image(200, 160).convert("RGBA")
        src_img.putalpha(Image.new("L", (200, 160), 180))
        buf = BytesIO()
        src_img.save(buf, "PNG")
        buf.seek(0)

        rect = (60, 50, 40, 30)
        result = Image.open(lama.remove(buf, rect, 10, preset="text"))
        inputs = session.return_value.run.call_args.args[1]
        self.assertEqual(inputs["image"].shape, (1, 3, 512, 512))
        self.assertEqual(inputs["mask"].shape, (1, 1, 512, 512))
        self.assertEqual(inputs["mask"].max(), 1.0)
        self.assertEqual(inputs["mask"].min(), 0.0)

        src_arr = np.asarray(src_img)
        res_arr = np.asarray(result)
        self.assertEqual(res_arr.shape, src_arr.shape)
        np.testing.assert_array_equal(res_arr[:, :, 3], src_arr[:, :, 3])
        np.testing.assert_array_equal(res_arr[50:80, 60:100, :3], 201)
        dx0, dy0, dx1, dy1 = lama._dilated_box(rect, 200, 160, lama.PRESETS["text"].dilate)
        outside = np.ones((160, 200), dtype=bool)
        outside[dy0:dy1, dx0:dx1] = False
        np.testing.assert_array_equal(res_arr[outside], src_arr[outside])

    @patch.object(lama, "_session")
    def test_exif_orientation_transposed(self, session):
        session.return_value.run.return_value = [
            np.full((1, 3, 512, 512), 180, np.float32)
        ]
        result = Image.open(lama.remove(_picture(orientation=6), (20, 40, 30, 30), 10))
        self.assertEqual(result.size, (80, 160))
        self.assertEqual(result.getpixel((0, 0)), (10, 20, 30, 65))
        self.assertEqual(result.getpixel((35, 55)), (180, 180, 180, 65))

    @patch.object(lama, "_session")
    def test_all_presets_accepted(self, session):
        session.return_value.run.return_value = [
            np.full((1, 3, 512, 512), 150, np.float32)
        ]
        for preset in lama.PRESETS:
            result = Image.open(lama.remove(_picture(), (30, 20, 24, 18), 10, preset=preset))
            self.assertEqual(result.size, (160, 80))

    @patch.object(lama, "_session")
    def test_strip_tiling_horizontal_and_vertical(self, session):
        session.return_value.run.return_value = [
            np.full((1, 3, 512, 512), 190, np.float32)
        ]
        buf = BytesIO()
        Image.new("RGB", (1000, 300), (20, 40, 60)).save(buf, "PNG")
        buf.seek(0)
        res = Image.open(lama.remove(buf, (100, 120, 600, 40), 10, preset="watermark"))
        self.assertGreaterEqual(session.return_value.run.call_count, 2)
        self.assertEqual(res.getpixel((0, 0)), (20, 40, 60))
        self.assertEqual(res.getpixel((400, 140)), (190, 190, 190))

        session.return_value.run.reset_mock()
        buf2 = BytesIO()
        Image.new("RGB", (300, 1000), (25, 45, 65)).save(buf2, "PNG")
        buf2.seek(0)
        res2 = Image.open(lama.remove(buf2, (120, 100, 40, 600), 10, preset="watermark"))
        self.assertGreaterEqual(session.return_value.run.call_count, 2)
        self.assertEqual(res2.getpixel((0, 0)), (25, 45, 65))
        self.assertEqual(res2.getpixel((140, 400)), (190, 190, 190))

    @patch.object(lama, "_session")
    def test_coarse_to_fine_refinement_on_large_selection(self, session):
        session.return_value.run.return_value = [
            np.full((1, 3, 512, 512), 175, np.float32)
        ]
        buf = BytesIO()
        Image.new("RGB", (1200, 1200), (30, 50, 70)).save(buf, "PNG")
        buf.seek(0)
        res = Image.open(lama.remove(buf, (350, 350, 320, 320), 10, preset="object"))
        self.assertGreater(session.return_value.run.call_count, 1)
        self.assertEqual(res.getpixel((0, 0)), (30, 50, 70))
        self.assertEqual(res.getpixel((500, 500)), (175, 175, 175))

    def test_invalid_selection_preset_and_limits(self):
        for rect in [(-1, 0, 3, 4), (0, 0, 160, 80), (159, 2, 2, 2), (0, 0, 0, 1)]:
            with self.assertRaises(ValueError):
                lama.remove(_picture(), rect, 10)
        with self.assertRaises(ValueError):
            lama.remove(_picture(), (10, 10, 20, 20), 10, preset="nonexistent")
        with self.assertRaises(OverflowError):
            lama.remove(_picture(), (1, 2, 3, 4), 0)

    @patch.dict(os.environ, LAMA_MODEL_PATH="missing-model-for-test.onnx")
    def test_missing_model(self):
        lama._reset_session()
        with self.assertRaises(lama.ModelUnavailable):
            lama.remove(_picture(), (1, 2, 3, 4), 10)

    @patch.object(lama, "_session")
    def test_concurrent_requests_isolated(self, session):
        """Concurrent requests on different images must not bleed into each other."""
        def fake_run(_outputs, inputs):
            mean_rgb = inputs["image"][0].mean(axis=(1, 2)) * 255.0
            out = np.empty((1, 3, 512, 512), dtype=np.float32)
            out[0, 0] = mean_rgb[0]
            out[0, 1] = mean_rgb[1]
            out[0, 2] = mean_rgb[2]
            return [out]

        mock_sess = MagicMock()
        mock_sess.run.side_effect = fake_run
        session.return_value = mock_sess

        colors = [(20, 40, 60), (200, 30, 50), (40, 210, 70), (60, 80, 220)]

        def worker(rgb):
            buf = _picture(size=(120, 120), color=rgb, mode="RGB")
            out = Image.open(lama.remove(buf, (40, 40, 30, 30), 10, preset="logo"))
            return out.getpixel((0, 0)), out.getpixel((55, 55))

        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(worker, colors))

        for rgb, (corner, center) in zip(colors, results):
            self.assertEqual(corner, rgb)
            for c_got, c_exp in zip(center, rgb):
                self.assertAlmostEqual(c_got, c_exp, delta=2)

    @unittest.skipUnless(os.getenv("LAMA_MODEL_PATH"), "Set LAMA_MODEL_PATH for real inference")
    def test_local_model_logo_removal_regression(self):
        """Paste the project's own logo onto a textured background and verify robust removal.

        Tolerances are set with wide margins so minor CPU/ONNX Runtime numeric drift never flakes:
        1. Outside the dilated box: strict byte-identical match.
        2. Inside the mask: MAE vs clean original drops below 40% of the logo-corrupted MAE.
        3. Logo gone: normalized cross-correlation against the pasted logo template < 0.35.
        4. Loose absolute SSIM floor inside the mask: > 0.70 (measured ~0.90+).
        """
        lama._reset_session()
        clean = _textured_image(640, 480)
        logo = Image.open(_PROJECT_LOGO).convert("RGBA")
        target_w = 100
        target_h = max(1, round(logo.height * (target_w / logo.width)))
        logo = logo.resize((target_w, target_h), Image.Resampling.LANCZOS)
        r, g, b, a = logo.split()
        logo = Image.merge("RGBA", (r, g, b, a.point(lambda v: int(v * 0.85))))

        x, y = 480, 330
        rect = (x, y, target_w, target_h)
        dirty_rgba = clean.convert("RGBA")
        dirty_rgba.alpha_composite(logo, (x, y))
        dirty = dirty_rgba.convert("RGB")

        buf = BytesIO()
        dirty.save(buf, "PNG")
        buf.seek(0)
        out = Image.open(lama.remove(buf, rect, 10, preset="logo")).convert("RGB")

        clean_arr = np.asarray(clean)
        dirty_arr = np.asarray(dirty)
        out_arr = np.asarray(out)

        # 1. Strict byte-identical outside the dilated box.
        dx0, dy0, dx1, dy1 = lama._dilated_box(rect, 640, 480, lama.PRESETS["logo"].dilate)
        outside = np.ones((480, 640), dtype=bool)
        outside[dy0:dy1, dx0:dx1] = False
        np.testing.assert_array_equal(out_arr[outside], dirty_arr[outside])

        # 2. Relative improvement inside the mask: MAE drops to < 40% of the logo-corrupted MAE.
        c_crop = clean_arr[y : y + target_h, x : x + target_w]
        d_crop = dirty_arr[y : y + target_h, x : x + target_w]
        o_crop = out_arr[y : y + target_h, x : x + target_w]
        mae_dirty = float(np.mean(np.abs(c_crop.astype(np.float32) - d_crop.astype(np.float32))))
        mae_out = float(np.mean(np.abs(c_crop.astype(np.float32) - o_crop.astype(np.float32))))
        self.assertLess(mae_out, mae_dirty * 0.40)

        # 3. Logo gone: low normalized cross-correlation against the logo delta template.
        logo_delta = d_crop.astype(np.float32) - c_crop.astype(np.float32)
        out_delta = o_crop.astype(np.float32) - c_crop.astype(np.float32)
        self.assertLess(abs(_ncc(out_delta, logo_delta)), 0.35)

        # 4. Loose absolute SSIM floor inside the masked crop.
        self.assertGreater(_ssim_rgb(c_crop, o_crop), 0.70)


class TestRemoveApiEndpoint(unittest.TestCase):
    def setUp(self):
        from flask import Flask
        from backend.image_converter.presentation.web import routes

        self.routes = routes
        app = Flask(__name__)
        app.register_blueprint(routes.api_blueprint, url_prefix="/api/v1")
        self.client = app.test_client()

    def _post_remove(self, data):
        return self.client.post(
            "/api/v1/editor/remove",
            data=data,
            content_type="multipart/form-data",
        )

    @patch.object(lama, "_session")
    def test_every_preset_succeeds_and_returns_png(self, session):
        session.return_value.run.return_value = [
            np.full((1, 3, 512, 512), 160, np.float32)
        ]
        for preset in lama.PRESETS:
            resp = self._post_remove(
                {
                    "file": (_picture(), "sample.png"),
                    "x": "10",
                    "y": "10",
                    "width": "20",
                    "height": "15",
                    "preset": preset,
                }
            )
            self.assertEqual(resp.status_code, 200, f"preset={preset} body={resp.data}")
            self.assertEqual(resp.mimetype, "image/png")
            self.assertEqual(resp.headers.get("Cache-Control"), "no-store")
            self.assertEqual(Image.open(BytesIO(resp.data)).size, (160, 80))

    def test_error_paths_400_413_422_503(self):
        r = self._post_remove(
            {
                "file": (_picture(), "sample.png"),
                "x": "10",
                "y": "10",
                "width": "20",
                "height": "15",
                "preset": "bogus",
            }
        )
        self.assertEqual(r.status_code, 400)

        r = self._post_remove(
            {
                "file": (BytesIO(b"not-an-image"), "bad.png"),
                "x": "1",
                "y": "1",
                "width": "5",
                "height": "5",
            }
        )
        self.assertEqual(r.status_code, 422)

        with patch.dict(os.environ, LAMA_MODEL_PATH="missing-model-for-api-test.onnx"):
            lama._reset_session()
            r = self._post_remove(
                {
                    "file": (_picture(), "sample.png"),
                    "x": "10",
                    "y": "10",
                    "width": "20",
                    "height": "15",
                }
            )
            self.assertEqual(r.status_code, 503)

        with patch.object(lama, "remove", side_effect=OverflowError("too large")):
            r = self._post_remove(
                {
                    "file": (_picture(), "sample.png"),
                    "x": "10",
                    "y": "10",
                    "width": "20",
                    "height": "15",
                }
            )
            self.assertEqual(r.status_code, 413)
