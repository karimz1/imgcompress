from unittest.mock import MagicMock
from backend.image_converter.infrastructure.logger import Logger
from backend.image_converter.core.image_conversion_processor import ImageConversionProcessor
from backend.image_converter.core.factory.jpeg_converter import JpegConverter
from backend.image_converter.core.enums.image_format import ImageFormat
from tests.test_utils import capture_stdout, capture_logger_output
from backend.image_converter.application.dtos import PageProcessingResult
import pytest

@pytest.fixture
def mock_logger():
    """
    Returns a Logger instance for testing. 
    Debug=True for color output (if desired), and JSON mode off by default.
    """
    return Logger(debug=True, json_output=False)

@pytest.fixture
def mock_converter():
    """
    Returns a MagicMock for the FileManager class to avoid filesystem operations.
    """
    return MagicMock(spec=JpegConverter)

def test_When_OutputResultsRunsInJsonMode_Expect_SummarySerialized(mock_converter):
    """
    Test that output_results prints valid JSON when json_output=True,
    capturing the printed JSON via capture_stdout.
    """
    processor = ImageConversionProcessor(source="/mock/source",
        destination="/mock/destination",
        image_format=ImageFormat.JPEG,
        quality=80,
        width=800,
        debug=False,
        json_output=True)
    processor.prepare_destination = MagicMock()
    processor.logger.logs = []
    processor.converter = mock_converter
    processor.results = [
        PageProcessingResult(
            file="test1.jpg",
            source="/mock/source/test1.jpg",
            destination="/mock/destination/test1.jpg",
            original_width=2000,
            resized_width=800,
            is_successful=True,
        ),
        PageProcessingResult(
            file="test2.jpg",
            source="/mock/source/test2.jpg",
            destination="/mock/destination/test2.jpg",
            original_width=3000,
            resized_width=800,
            is_successful=True,
        ),
    ]

    summary = processor.generate_summary()
    output = capture_stdout(processor.output_results, summary)

    import json
    output_json = json.loads(output)
    expected_json = {
        "status": "complete",
        "conversion_results": {
            "files": [
                {
                    "file": "test1.jpg",
                    "source": "/mock/source/test1.jpg",
                    "destination": "/mock/destination/test1.jpg",
                    "original_width": 2000,
                    "resized_width": 800,
                    "is_successful": True,
                    "error": None,
                },
                {
                    "file": "test2.jpg",
                    "source": "/mock/source/test2.jpg",
                    "destination": "/mock/destination/test2.jpg",
                    "original_width": 3000,
                    "resized_width": 800,
                    "is_successful": True,
                    "error": None,
                },
            ],
            "file_processing_summary": {
                "total_files_count": 2,
                "successful_files_count": 2,
                "failed_files_count": 0,
            },
        },
    }
    assert output_json == expected_json


def test_When_OutputResultsRunsInTextModeWithErrors_Expect_FailuresLogged(mock_converter):
    """
    Test that output_results logs plain text when json_output=False,
    capturing logger-based messages via capture_logger_output.
    """
    processor = ImageConversionProcessor(source="/mock/source",
        destination="/mock/destination",
        image_format=ImageFormat.JPEG,
        quality=80,
        width=800,
        debug=True,
        json_output=False)
    processor.prepare_destination = MagicMock()

    processor.logger.logs = []
    processor.converter = mock_converter

    processor.results = [
        PageProcessingResult(
            file="test1.jpg",
            source="/mock/source/test1.jpg",
            destination="/mock/destination/test1.jpg",
            original_width=2000,
            resized_width=800,
            is_successful=True,
        ),
        PageProcessingResult(
            file="test2.jpg",
            source="/mock/source/test2.jpg",
            destination="/mock/destination/test2.jpg",
            original_width=None,
            resized_width=None,
            is_successful=False,
            error="Mock failure",
        ),
    ]

    summary = processor.generate_summary()
    output = capture_logger_output(processor.output_results, summary)
    assert "Summary: 2 file(s) processed, 1 error(s)." in output
    assert "Failed: test2.jpg - Error: Mock failure" in output

def test_When_DebugModeEnabled_Expect_LogsBypassStorage(mock_logger):
    """
    Test debug mode logs different levels but doesn't store them 
    in json_output=False mode.
    """
    logger = mock_logger
    logger.debug = True

    logger.log("Mock: Debug - Debugging info...", "debug")
    logger.log("Mock: Info - Just an info message.", "info")
    logger.log("Mock: Warning - Heads up!", "warning")
    logger.log("Mock: Error - occurred!", "error")

    assert len(logger.logs) == 0


def test_When_TwoInputsShareAName_Expect_BothOutputsKept(tmp_path):
    from PIL import Image

    source = tmp_path / "in"
    destination = tmp_path / "out"
    source.mkdir()
    Image.new("RGB", (30, 20), (255, 0, 0)).save(source / "photo.jpg")
    Image.new("RGB", (30, 20), (0, 0, 255)).save(source / "photo.png")

    processor = ImageConversionProcessor(source=str(source),
        destination=str(destination),
        image_format=ImageFormat.WEBP,
        quality=80)
    processor.run()

    assert sorted(p.name for p in destination.iterdir()) == ["photo.webp", "photo_1.webp"]
    colors = {Image.open(p).convert("RGB").getpixel((5, 5)) for p in destination.iterdir()}
    assert len(colors) == 2


def _write_inputs(folder, colors):
    from PIL import Image

    folder.mkdir(parents=True, exist_ok=True)
    for name, color in colors.items():
        Image.new("RGB", (30, 20), color).save(folder / name)


def _run_cli(source, destination, image_format):
    ImageConversionProcessor(source=str(source),
        destination=str(destination),
        image_format=image_format,
        quality=80).run()


def _output_colors(destination):
    from PIL import Image

    return {Image.open(p).convert("RGB").getpixel((5, 5)) for p in destination.iterdir()}


def test_When_TwoInputsDifferOnlyByNameCase_Expect_BothOutputsKept(tmp_path):
    source = tmp_path / "in"
    destination = tmp_path / "out"
    _write_inputs(source, {"Photo.bmp": (255, 0, 0), "photo.png": (0, 0, 255)})

    _run_cli(source, destination, ImageFormat.WEBP)

    # Compared without case, because macOS and Windows treat Photo.webp and photo.webp as one file.
    names = [p.name.casefold() for p in destination.iterdir()]
    assert len(names) == 2
    assert len(set(names)) == 2
    assert len(_output_colors(destination)) == 2


def test_When_TwoInputsShareANameAndOutputIsPdf_Expect_BothOutputsKept(tmp_path):
    source = tmp_path / "in"
    destination = tmp_path / "out"
    _write_inputs(source, {"photo.jpg": (255, 0, 0), "photo.png": (0, 0, 255)})

    _run_cli(source, destination, ImageFormat.PDF)

    assert sorted(p.name for p in destination.iterdir()) == ["photo.pdf", "photo_1.pdf"]


def test_When_RunIsRepeatedIntoSameOutputDir_Expect_NoExtraFiles(tmp_path):
    source = tmp_path / "in"
    destination = tmp_path / "out"
    _write_inputs(source, {"photo.jpg": (255, 0, 0), "photo.png": (0, 0, 255)})

    _run_cli(source, destination, ImageFormat.WEBP)
    first = sorted(p.name for p in destination.iterdir())
    _run_cli(source, destination, ImageFormat.WEBP)

    assert first == ["photo.webp", "photo_1.webp"]
    assert sorted(p.name for p in destination.iterdir()) == first
    assert len(_output_colors(destination)) == 2


def test_When_SourceIsSingleFile_Expect_OutputNameUnchanged(tmp_path):
    source = tmp_path / "in"
    destination = tmp_path / "out"
    _write_inputs(source, {"photo.png": (0, 0, 255)})
    destination.mkdir()

    _run_cli(source / "photo.png", destination, ImageFormat.WEBP)
    _run_cli(source / "photo.png", destination, ImageFormat.WEBP)

    assert sorted(p.name for p in destination.iterdir()) == ["photo.webp"]
