import os
import unittest
from io import BytesIO
from unittest.mock import patch

import numpy as np
from PIL import Image

from backend.image_converter.infrastructure import lama


def picture(orientation=1):
    stream = BytesIO()
    exif = Image.Exif()
    exif[274] = orientation
    Image.new("RGBA", (160, 80), (10, 20, 30, 65)).save(stream, "PNG", exif=exif)
    stream.seek(0)
    return stream


class TestRemove(unittest.TestCase):
    @patch.object(lama, "_session")
    def test_mask_and_composite(self, session):
        session.return_value.run.return_value = [np.full((1, 3, 512, 512), 201, np.float32)]
        result = Image.open(lama.remove(picture(6), (50, 130, 30, 30), 10))
        inputs = session.return_value.run.call_args.args[1]
        self.assertEqual(inputs["image"].shape, (1, 3, 512, 512))
        self.assertAlmostEqual(float(inputs["image"].max()), 30 / 255)
        self.assertEqual(inputs["mask"].shape, (1, 1, 512, 512))
        self.assertEqual(inputs["mask"].max(), 1)
        self.assertEqual(inputs["mask"].min(), 0)
        expected = Image.new("RGBA", (80, 160), (10, 20, 30, 65))
        expected.paste((201, 201, 201, 65), (50, 130, 80, 160))
        np.testing.assert_array_equal(result, expected)

    def test_invalid_selection(self):
        for rect in [(-1, 0, 3, 4), (0, 0, 160, 80), (159, 2, 2, 2), (0, 0, 0, 1)]:
            with self.assertRaises(ValueError):
                lama.remove(picture(), rect, 10)
        with self.assertRaises(OverflowError):
            lama.remove(picture(), (1, 2, 3, 4), 0)

    @patch.dict(os.environ, LAMA_MODEL_PATH="missing-model-for-test.onnx")
    def test_missing_model(self):
        lama._session.cache_clear()
        with self.assertRaises(lama.ModelUnavailable):
            lama.remove(picture(), (1, 2, 3, 4), 10)

    @unittest.skipUnless(os.getenv("LAMA_MODEL_PATH"), "Set LAMA_MODEL_PATH for real inference")
    def test_local_model(self):
        result = Image.open(lama.remove(picture(), (10, 10, 30, 20), 10))
        self.assertEqual(result.size, (160, 80))
        self.assertEqual(result.getpixel((0, 0)), (10, 20, 30, 65))
