"""Real offline OCR, required in the focused PDF CI job and optional on native setups."""

from contextlib import closing
from io import BytesIO
import os
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
import pypdfium2 as pdfium
import pytest
from werkzeug.datastructures import FileStorage

from backend.image_converter.infrastructure.pdfium_lock import PDFIUM_LOCK
from backend.image_converter.presentation.web.services.pdf_workspace_service import PdfWorkspaceService


@pytest.mark.parametrize(("language", "text_sample", "expected"), [
    ("eng", "HELLO OCR DOCUMENT", "HELLO"),
    ("deu", "Grüße aus Köln und Düsseldorf", "Grüße aus Köln"),
    ("auto", "Grüße aus Köln.\nÜbergröße und Straßenverkehr.", "Übergröße"),
])
def test_real_ocr_adds_searchable_text_only_after_rasterization(language, text_sample, expected):
    service = PdfWorkspaceService()
    status = service.ocr.status()
    required = {"eng", "deu"} if language == "auto" else {language}
    if not required.issubset(status["languages"]):
        if os.environ.get("IMGCOMPRESS_REQUIRE_OCR") == "true":
            pytest.fail("This CI job requires local Tesseract with the test language data.")
        pytest.skip("Tesseract with the test language data is not installed on this native setup.")
    font_path = Path(__file__).resolve().parents[2] / "backend/image_converter/assets/fonts/inter/Inter-Regular.ttf"
    with Image.new("RGB", (1600, 500), "white") as image, BytesIO() as buffer:
        ImageDraw.Draw(image).text((80, 100), text_sample, font=ImageFont.truetype(str(font_path), 80), fill="black")
        image.save(buffer, format="PNG")
        source = FileStorage(BytesIO(buffer.getvalue()), filename="ocr-input.png")
    plan = [{"source": 0, "page": 0}]
    plain = service.merge([source], plan)
    with PDFIUM_LOCK, pdfium.PdfDocument(plain) as document, closing(document[0]) as page, closing(page.get_textpage()) as text:
        assert text.get_text_range() == ""
    recognized = service.merge([source], plan, ocr=True, language=language)
    with PDFIUM_LOCK, pdfium.PdfDocument(recognized) as document, closing(document[0]) as page, closing(page.get_textpage()) as text:
        assert expected in text.get_text_range()
        assert page.get_size() == (1200, 375)
        assert document.count_attachments() == 0
