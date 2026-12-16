import pytest
from io import BytesIO

from PIL import Image

from backend.image_converter.application.dtos import ConversionDetails
from backend.image_converter.core.factory.converter_factory import ImageConverterFactory
from backend.image_converter.core.factory.jpeg_converter import JpegConverter, _normalize_for_jpeg
from backend.image_converter.core.factory.pdf_converter import PdfConverter, _normalize_for_pdf
from backend.image_converter.core.factory.png_converter import PngConverter
from backend.image_converter.core.factory.rembg_png_converter import RembgPngConverter
from backend.image_converter.core.enums.image_format import ImageFormat
from backend.image_converter.infrastructure.logger import Logger

@pytest.fixture
def sample_rgba_png():
    """Create a 64x64 RGBA image in memory."""
    buf = BytesIO()
    img = Image.new("RGBA", (64, 64), (0, 255, 0, 128))                     
    img.save(buf, format="PNG")
    return buf.getvalue()

@pytest.fixture
def mock_logger():
    """A basic logger stub."""
    return Logger(debug=True, json_output=False)

def test_When_ImageContainsTransparency_Expect_JpegConverterFlattensAlpha(sample_rgba_png, tmp_path, mock_logger):
    """
    Ensure JpegConverter composites alpha over white.
    """
    converter = JpegConverter(quality=80, logger=mock_logger)
    source_path = "/fake/source.png"
    dest_path = str(tmp_path / "out.jpg")

    result = converter.convert(sample_rgba_png, source_path, dest_path)
    assert result.is_successful is True
    assert result.error is None
    assert isinstance(result.value, ConversionDetails)
    assert result.value.destination == dest_path

                                             
    with open(dest_path, "rb") as f:
        output_data = f.read()
    with Image.open(BytesIO(output_data)) as out_img:
        assert out_img.mode == "RGB"
                                           
        assert out_img.size == (64, 64)
        assert all(abs(actual - expected) <= 2 for actual, expected in zip(out_img.getpixel((32, 32)), (127, 255, 127)))


@pytest.mark.parametrize("mode", ["RGBA", "LA"])
def test_When_NormalizingTransparencyForJpeg_Expect_WhiteCompositeAtEveryAlpha(mode):
    alphas = [0, 1, 127, 128, 254, 255]
    colour = (30, 120, 210) if mode == "RGBA" else (70,)
    with Image.new(mode, (len(alphas), 1)) as source:
        source.putdata([(*colour, alpha) for alpha in alphas])
        with _normalize_for_jpeg(source) as result:
            rgb = colour if mode == "RGBA" else colour * 3
            expected = [tuple((channel * alpha + 255 * (255 - alpha) + 127) // 255 for channel in rgb) for alpha in alphas]
            assert result.mode == "RGB"
            assert list(result.get_flattened_data()) == expected


def test_When_PaletteImageHasTransparency_Expect_JpegFlattensOntoWhite():
    with Image.new("P", (2, 1)) as source:
        source.putpalette([0, 0, 0, 0, 128, 0])
        source.putdata([0, 1])
        source.info["transparency"] = 0
        with _normalize_for_jpeg(source) as result:
            assert result.mode == "RGB"
            assert list(result.get_flattened_data()) == [(255, 255, 255), (0, 128, 0)]


@pytest.mark.parametrize("normalize", [_normalize_for_jpeg, _normalize_for_pdf])
def test_When_Source16BitGrayscale_Expect_ScaledTo8BitNotClipped(normalize):
    ramp = [0, 32768, 65535]
    buf = BytesIO()
    with Image.new("I;16", (len(ramp), 1)) as image:
        image.putdata(ramp)
        image.save(buf, format="PNG")
    with Image.open(BytesIO(buf.getvalue())) as source:
        assert source.mode == "I;16"
        with normalize(source) as result:
            assert result.mode == "RGB"
            assert [pixel[0] for pixel in result.get_flattened_data()] == [0, 128, 255]


def test_When_PaletteImageHasTransparency_Expect_PdfFlattensOntoWhite():
    with Image.new("P", (2, 1)) as source:
        source.putpalette([0, 0, 0, 0, 128, 0])
        source.putdata([0, 1])
        source.info["transparency"] = 0
        with _normalize_for_pdf(source) as result:
            assert result.mode == "RGB"
            assert list(result.get_flattened_data()) == [(255, 255, 255), (0, 128, 0)]


def test_When_NormalizingExifRotationForJpeg_Expect_UprightPixelsAndNoOrientationTag():
    red, green, yellow = (255, 0, 0), (0, 255, 0), (255, 255, 0)
    blue, cyan, magenta = (0, 0, 255), (0, 255, 255), (255, 0, 255)
    with Image.new("RGB", (3, 2)) as source:
        source.putdata([red, green, yellow, blue, cyan, magenta])
        source.getexif()[0x0112] = 6
        result = _normalize_for_jpeg(source)
        assert result.size == (2, 3)
        assert list(result.get_flattened_data()) == [blue, red, cyan, green, magenta, yellow]
        assert 0x0112 not in result.getexif()

def _rotated_phone_jpeg() -> bytes:
    """400x200 pixels stored with EXIF Orientation=6, displayed as 200x400."""
    buf = BytesIO()
    exif = Image.Exif()
    exif[0x0112] = 6
    Image.new("RGB", (400, 200), (255, 0, 0)).save(buf, format="JPEG", exif=exif)
    return buf.getvalue()


def test_When_JpegHasExifRotation_Expect_PngConverterOutputsUprightImage(mock_logger):
    output = PngConverter(logger=mock_logger).encode_to_bytes(_rotated_phone_jpeg())
    with Image.open(BytesIO(output)) as out_img:
        assert out_img.size == (200, 400)


def test_When_SourceIsCmykJpeg_Expect_PngConverterOutputsRgb(mock_logger):
    buf = BytesIO()
    Image.new("CMYK", (8, 8), (0, 255, 255, 0)).save(buf, format="JPEG")
    output = PngConverter(logger=mock_logger).encode_to_bytes(buf.getvalue())
    with Image.open(BytesIO(output)) as out_img:
        assert out_img.mode == "RGB"
        assert all(abs(a - b) <= 4 for a, b in zip(out_img.getpixel((4, 4)), (255, 0, 0)))


def test_When_SourceIs16BitBigEndianTiff_Expect_PngConverterKeeps16BitValues(mock_logger):
    buf = BytesIO()
    source = Image.new("I;16B", (8, 8), 40000)
    source.putpixel((0, 0), 1000)
    source.save(buf, format="TIFF")
    output = PngConverter(logger=mock_logger).encode_to_bytes(buf.getvalue())
    with Image.open(BytesIO(output)) as out_img:
        assert out_img.mode in ("I", "I;16", "I;16B")
        assert out_img.getpixel((0, 0)) == 1000
        assert out_img.getpixel((4, 4)) == 40000


def test_When_ImageContainsTransparency_Expect_PngConverterPreservesAlpha(sample_rgba_png, tmp_path, mock_logger):
    """
    Ensure PngConverter preserves alpha channel.
    """
    converter = PngConverter(logger=mock_logger)
    source_path = "/fake/source.png"
    dest_path = str(tmp_path / "out.png")

    result = converter.convert(sample_rgba_png, source_path, dest_path)
    assert result.is_successful is True
    assert result.error is None
    assert isinstance(result.value, ConversionDetails)
    assert result.value.destination == dest_path

    with open(dest_path, "rb") as f:
        output_data = f.read()
    with Image.open(BytesIO(output_data)) as out_img:
        assert out_img.mode == "RGBA"                       
        assert out_img.size == (64, 64)


def test_When_RembgRequested_Expect_FactoryReturnsRembgConverter(mock_logger):
    converter = ImageConverterFactory.create_converter(
        ImageFormat.PNG,
        80,
        mock_logger,
        use_rembg=True,
    )
    assert isinstance(converter, RembgPngConverter)


def test_When_RembgConverts_Expect_PngWithAlpha(sample_rgba_png, tmp_path, mock_logger, monkeypatch):
    sample_path = tmp_path / "test_image.png"
    sample_path.write_bytes(sample_rgba_png)
    image_data = sample_path.read_bytes()

    def fake_new_session(model_name: str):
        return {"model": model_name}

    def fake_remove(data, session, post_process_mask, alpha_matting):
        assert data == image_data
        assert post_process_mask is True
        assert alpha_matting is False
        buffer = BytesIO()
        img = Image.new("RGBA", (32, 32), (255, 0, 0, 128))
        img.save(buffer, format="PNG")
        return buffer.getvalue()

    import sys
    from unittest.mock import MagicMock
    mock_rembg = MagicMock()
    mock_rembg.new_session = fake_new_session
    mock_rembg.remove = fake_remove
    monkeypatch.setitem(sys.modules, "rembg", mock_rembg)

    converter = RembgPngConverter(logger=mock_logger, model_name="u2net")
    dest_path = tmp_path / "out.png"
    result = converter.convert(image_data, str(sample_path), str(dest_path))

    assert result.is_successful is True
    assert result.error is None
    assert isinstance(result.value, ConversionDetails)
    assert result.value.destination == str(dest_path)

    with Image.open(dest_path) as out_img:
        assert out_img.mode == "RGBA"


def _three_step_source(mode: str, values, container: str) -> bytes:
    """A 300x100 image with three vertical bands (left, middle, right) holding ``values``."""
    image = Image.new(mode, (3, 1))
    if mode == "RGB":
        values = [(value, value, value) for value in values]
    image.putdata(values)
    buf = BytesIO()
    image.resize((300, 100), Image.NEAREST).save(buf, format=container)
    return buf.getvalue()


def _encode_for_output(output: str, source: bytes, logger) -> bytes:
    from backend.image_converter.core.factory.avif_converter import AvifConverter
    from backend.image_converter.core.factory.webp_converter import WebpConverter

    if output == "jpeg":
        return JpegConverter(quality=95, logger=logger).encode_to_bytes(source)
    if output == "avif":
        return AvifConverter(quality=95, logger=logger).encode_to_bytes(source)
    if output == "webp":
        return WebpConverter(quality=95, logger=logger, lossless=True).encode_to_bytes(source)
    return PdfConverter(logger=logger).encode_to_bytes(source)


def _band_values(output: str, data: bytes):
    if output == "pdf":
        import pypdfium2

        image = pypdfium2.PdfDocument(data)[0].render(scale=1).to_pil()
    else:
        image = Image.open(BytesIO(data))
    gray = image.convert("L")
    middle = gray.height // 2
    return [gray.getpixel((gray.width * (2 * i + 1) // 6, middle)) for i in range(3)]


@pytest.mark.parametrize("output", ["jpeg", "avif", "pdf", "webp"])
@pytest.mark.parametrize(
    "mode, container",
    [("I;16", "PNG"), ("I;16", "TIFF"), ("I;16B", "TIFF"), ("I", "TIFF")],
)
def test_When_SourceIs16BitGrayscaleVariant_Expect_AllOutputsScaledTo8Bit(mode, container, output):
    source = _three_step_source(mode, [0, 32768, 65535], container)
    with Image.open(BytesIO(source)) as src:
        assert src.mode == mode

    data = _encode_for_output(output, source, Logger())

    bands = _band_values(output, data)
    assert bands[0] <= 3
    assert abs(bands[1] - 128) <= 3
    assert bands[2] >= 252


@pytest.mark.parametrize("output", ["jpeg", "avif", "pdf", "webp"])
@pytest.mark.parametrize("mode", ["L", "RGB"])
def test_When_SourceIs8BitGrayscale_Expect_AllOutputsUnchanged(mode, output):
    source = _three_step_source(mode, [0, 128, 255], "PNG")

    data = _encode_for_output(output, source, Logger())

    bands = _band_values(output, data)
    assert bands[0] <= 3
    assert abs(bands[1] - 128) <= 3
    assert bands[2] >= 252
