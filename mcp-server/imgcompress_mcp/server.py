"""The MCP server: imgcompress as tools for an AI assistant.

The MCP client (Claude Desktop, Claude Code, an IDE, ...) starts it on the same
computer and talks to it over stdio, so it opens no port. It is one more client
of the REST API (/api/v1), like the web UI: the images are converted by your
own imgcompress container, and this process only reads the input files and
saves the results.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

import httpx2
from mcp.server.mcpserver import Context, MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.types import ToolAnnotations
from pydantic import Field

from imgcompress_mcp import __version__
from imgcompress_mcp.api import ImgcompressApi, ImgcompressError, Settings
from imgcompress_mcp.conversion import POLL_INTERVAL_SECONDS, ConversionResult, convert

# Values of the form fields of POST /api/v1/jobs (backend/image_converter/application/conversion_options.py).
# tests/test_container.py checks them against the OpenAPI document of a running container.
OutputFormat = Literal["jpeg", "png", "ico", "avif", "webp", "pdf"]
UpscaleTarget = Literal["2x", "4x", "8x", "1080p", "4k", "6k", "8k", "16k"]
UpscaleModel = Literal["general", "general-denoise-medium", "general-denoise-low", "anime"]
FitMode = Literal["crop", "blur", "solid", "transparent"]
FitAnchor = Literal["auto", "center", "top", "bottom", "left", "right"]
PdfPreset = Literal[
    "original", "a4-auto", "a4-portrait", "a4-landscape", "letter-auto", "letter-portrait", "letter-landscape",
    "mobile-portrait", "mobile-landscape",
]
PdfScale = Literal["fill", "fit"]
PdfQuality = Literal["small", "medium", "high", "ultra"]

MAX_FIT_DIMENSION = 8192

INSTRUCTIONS = (
    "imgcompress converts, compresses, resizes and edits images on the user's own self-hosted server; "
    "nothing is sent to a cloud service. Use convert_images with the paths of images or folders on this computer: "
    "the results are saved on this computer and the tool answers with their paths and sizes. "
    "list_formats lists the supported types, server_info the limits (largest upload, largest AI upscaling "
    "output) and whether the AI upscaling models are installed."
)


def create_server(
    settings: Settings,
    transport: httpx2.AsyncBaseTransport | None = None,
    poll_interval: float = POLL_INTERVAL_SECONDS,
) -> MCPServer:
    """The server with its tools.

    Tests pass a fake ``transport`` instead of the network, and a short ``poll_interval``.
    """
    server = MCPServer(
        "imgcompress",
        title="ImgCompress",
        instructions=INSTRUCTIONS,
        website_url="https://github.com/karimz1/imgcompress",
        version=__version__,
    )

    def api() -> ImgcompressApi:
        return ImgcompressApi(settings, transport=transport)

    @server.tool(
        annotations=ToolAnnotations(
            title="Convert images",
            read_only_hint=False,
            destructive_hint=False,
            idempotent_hint=False,
            open_world_hint=False,
        )
    )
    async def convert_images(
        files: Annotated[list[str], Field(
            min_length=1,
            description="Full paths of images or folders on this computer, e.g. /home/me/Pictures/photo.heic. "
            "A folder adds the images directly in it, not those in sub folders. 70+ types such as JPEG, PNG, "
            "HEIC, WebP, AVIF, PSD, SVG, PDF and TIFF (list_formats has them all).",
        )],
        format: Annotated[OutputFormat, Field(
            description="Output format. png, webp and avif keep transparency; ico is for favicons.",
        )],
        ctx: Context,
        output_dir: Annotated[str | None, Field(
            description="Folder for the results, created if missing. Default: the folder of the first file, "
            "or the first folder given.",
        )] = None,
        quality: Annotated[int | None, Field(
            ge=1, le=100, description="Compression quality for jpeg, webp and avif. Server default 85.",
        )] = None,
        width: Annotated[int | None, Field(
            ge=1, description="Resize to this width in pixels, keeping the aspect ratio. "
            "Ignored with upscale or fit_width/fit_height.",
        )] = None,
        target_size_kb: Annotated[int | None, Field(
            ge=1, description="Largest output file size in KiB. Quality is lowered until the file fits. "
            "Not with webp_lossless.",
        )] = None,
        remove_background: Annotated[bool, Field(
            description="Remove the background with the bundled AI model. Use png, webp or avif to keep "
            "the transparency.",
        )] = False,
        webp_lossless: Annotated[bool, Field(description="Lossless WebP (format webp only).")] = False,
        upscale: Annotated[UpscaleTarget | None, Field(
            description="AI upscaling (Real-ESRGAN): a factor, or a resolution the image is fitted into. "
            "Slow on a CPU, often minutes per image. Not for pdf.",
        )] = None,
        upscale_model: Annotated[UpscaleModel | None, Field(
            description="Model for upscale: general for photos (default), general-denoise-medium or "
            "general-denoise-low keep more fine detail and more noise, anime for drawings.",
        )] = None,
        fit_width: Annotated[int | None, Field(
            ge=1, le=MAX_FIT_DIMENSION, description="Fit to an exact output size: width in pixels. Needs fit_height. "
            "For example 1080 x 1080 for Instagram or 1280 x 720 for a YouTube thumbnail.",
        )] = None,
        fit_height: Annotated[int | None, Field(
            ge=1, le=MAX_FIT_DIMENSION, description="Fit to an exact output size: height in pixels. Needs fit_width.",
        )] = None,
        fit_mode: Annotated[FitMode | None, Field(
            description="Fit to size: crop fills the frame (default); blur, solid and transparent fit the "
            "whole image on that background.",
        )] = None,
        fit_anchor: Annotated[FitAnchor | None, Field(
            description="Fit mode crop: the part to keep. auto finds the subject (default).",
        )] = None,
        fit_color: Annotated[str | None, Field(
            description="Background colour for fit mode solid, as hex, e.g. #ffffff.",
        )] = None,
        fit_scale: Annotated[float | None, Field(
            ge=0.01, le=20, description="Fit to size: image size on the canvas; 1 is the largest size that still fits.",
        )] = None,
        fit_x: Annotated[float | None, Field(
            ge=-1, le=2, description="Fit to size: image centre as a share of the canvas width (0.5 = centred). "
            "Needs fit_y.",
        )] = None,
        fit_y: Annotated[float | None, Field(
            ge=-1, le=2, description="Fit to size: image centre as a share of the canvas height (0.5 = centred). "
            "Needs fit_x.",
        )] = None,
        pdf_preset: Annotated[PdfPreset | None, Field(
            description="Format pdf: page size. original (default) keeps each image's own size.",
        )] = None,
        pdf_scale: Annotated[PdfScale | None, Field(
            description="Format pdf with a page size: fit the image on the page (default), or fill the page.",
        )] = None,
        pdf_margin_mm: Annotated[float | None, Field(
            ge=0, le=30, description="Format pdf with a page size: page margin in millimetres (default 10).",
        )] = None,
        pdf_paginate: Annotated[bool, Field(
            description="Format pdf with a page size: split tall images over several pages.",
        )] = False,
        pdf_quality: Annotated[PdfQuality | None, Field(
            description="Format pdf: image resolution and compression (default high).",
        )] = None,
    ) -> ConversionResult:
        """Convert, compress, resize, upscale or edit images with imgcompress and save the results on this computer.

        The options combine, for example remove the background and fit to 1080 x 1080 as WebP in one call.
        Results go to output_dir (default: next to the first input). Existing files are never
        overwritten: a number is added instead (photo_1.webp). Inputs that fail are listed in `failed`,
        the others are still saved.
        """
        fields = form_fields(
            format=format, quality=quality, width=width, target_size_kb=target_size_kb,
            remove_background=remove_background, webp_lossless=webp_lossless,
            upscale=upscale, upscale_model=upscale_model,
            fit_width=fit_width, fit_height=fit_height, fit_mode=fit_mode, fit_anchor=fit_anchor,
            fit_color=fit_color, fit_scale=fit_scale, fit_x=fit_x, fit_y=fit_y,
            pdf_preset=pdf_preset, pdf_scale=pdf_scale, pdf_margin_mm=pdf_margin_mm,
            pdf_paginate=pdf_paginate, pdf_quality=pdf_quality,
        )
        try:
            async with api() as client:
                return await convert(
                    client, files, output_dir, fields, on_progress=ctx.report_progress, poll_interval=poll_interval
                )
        except ImgcompressError as error:
            raise ToolError(str(error)) from error

    @server.tool(annotations=ToolAnnotations(title="Supported formats", read_only_hint=True, open_world_hint=False))
    async def list_formats() -> dict[str, Any]:
        """The file types imgcompress reads (extensions such as .heic) and the output formats it writes."""
        try:
            async with api() as client:
                formats = await client.formats()
        except ImgcompressError as error:
            raise ToolError(str(error)) from error
        return {
            "supported_formats": formats.get("supported_formats", []),
            "output_formats": formats.get("output_formats", []),
        }

    @server.tool(annotations=ToolAnnotations(title="Server info", read_only_hint=True, open_world_hint=False))
    async def server_info() -> dict[str, Any]:
        """Which imgcompress this is: version, limits (largest upload, largest AI upscaling output, how long
        results are kept) and whether each AI upscaling model is installed."""
        try:
            async with api() as client:
                info = await client.info()
                models = await client.upscale_models()
        except ImgcompressError as error:
            raise ToolError(str(error)) from error
        return {"api_url": settings.api_base, **info, "upscale_models": models.get("models", [])}

    return server


def form_fields(**options: object) -> dict[str, str]:
    """The multipart fields for the options that were given. Unset options are left to the server's defaults."""
    return {
        name: "true" if value is True else str(value)
        for name, value in options.items()
        if value is not None and value is not False
    }


def main() -> None:
    create_server(Settings.from_env()).run()
